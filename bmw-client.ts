import { fetch } from "scripting"
import JSEncrypt from "./vendor/jsencrypt"
import type { KnownState, LockState, TireState, VehicleCheck, VehicleSnapshot } from "./domain"
import { BMW_HEADERS, BMW_HOST, brandUserAgent, COMPAT_HEADERS_X } from "./compat-config"
import { requestCompatNonce } from "./nonce-provider"
import { makeSession, loadSession, saveSession, type BMWSessionSecrets } from "./session-vault"
import { applyEnergyOverride } from "./storage"
import { loadCustomCarImage } from "./assets"

interface CaptchaChallenge {
  verifyId: string
  mobile: string
}

export interface SmsChallenge extends CaptchaChallenge {
  otpId: string
}

interface BMWLoginGrant {
  refreshToken: string
  gcid: string
}

interface RawTokenData {
  access_token?: unknown
  refresh_token?: unknown
  gcid?: unknown
  expires_in?: unknown
}

interface RawVehicle {
  vin?: unknown
  brand?: unknown
  model?: unknown
  licensePlate?: unknown
  properties?: Record<string, any>
  [key: string]: unknown
}

function dataFromString(value: string): Data {
  const data = Data.fromString(value)
  if (!data) throw new Error("DATA_ENCODING_FAILED")
  return data
}

export function normalizedMobile(value: string): string {
  const digits = value.replace(/\D/g, "")
  const mobile = digits.startsWith("86") ? digits : digits.length === 11 ? `86${digits}` : digits
  if (!/^86\d{11}$/.test(mobile)) throw new Error("MOBILE_INVALID")
  return mobile
}

export async function requestJSON<T>(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<T> {
  const response = await fetch(`${BMW_HOST}${path}`, {
    method: init.method ?? "GET",
    headers: { ...BMW_HEADERS, ...init.headers },
    body: init.body,
    timeout: 15,
    handleRedirect: async request => request.url.startsWith(BMW_HOST) ? request : null,
    debugLabel: `BMW ${path}`,
  })
  const text = await response.text()
  if (text.length > 2_000_000) throw new Error("BMW_RESPONSE_TOO_LARGE")
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error(`BMW_NON_JSON_${response.status}`)
  }
  if (!response.ok) {
    // 宝马会用 description 给出可读原因（如「账户已被锁定」），透出来供界面展示
    const description = (value as { description?: unknown } | null)?.description
    const error = new Error(`BMW_HTTP_${response.status}`) as Error & { serverMessage?: string }
    if (typeof description === "string" && description.trim()) {
      error.serverMessage = description.trim().slice(0, 200)
      console.warn(`BMW HTTP ${response.status} @ ${path}:`, error.serverMessage)
    }
    throw error
  }
  return value as T
}

function requireSuccessData<T>(value: unknown, operation: string): T {
  const result = value as { code?: unknown; data?: unknown; description?: unknown }
  if (result?.code !== 200 || result.data == null) {
    throw new Error(`${operation}_REJECTED`)
  }
  return result.data as T
}

// 降级：随机滑动位置（0.05 ~ 0.85）。用于没有任何像素读取 API 的环境（临时兼容，正式版更新后移除）
function randomCaptchaX(): string {
  return (0.05 + Math.random() * 0.8).toFixed(2)
}

// 三层策略保证成功率：getPixelData（3.3.0）→ pixelColor 稀疏采样（3.2.0 若有）→ 随机兜底
function findCaptchaPosition(base64: string): string {
  if (base64.length > 2_000_000) throw new Error("CAPTCHA_IMAGE_TOO_LARGE")
  const image = UIImage.fromBase64String(base64)
  if (!image) throw new Error("CAPTCHA_IMAGE_INVALID")
  if (typeof (image as any).getPixelData === "function") {
    return findCaptchaPositionFromPixels(image)
  }
  if (typeof (image as any).pixelColor === "function") {
    return findCaptchaPositionBySampling(image)
  }
  return randomCaptchaX()
}

const CAPTCHA_BLOCK_WIDTH = 15
const CAPTCHA_BLOCK_HEIGHT = 75
const CAPTCHA_TARGET = [220, 230, 221]
const CAPTCHA_TOLERANCE = 15

function captchaColorMatches(r: number, g: number, b: number): boolean {
  return Math.abs(r - CAPTCHA_TARGET[0]) <= CAPTCHA_TOLERANCE &&
    Math.abs(g - CAPTCHA_TARGET[1]) <= CAPTCHA_TOLERANCE &&
    Math.abs(b - CAPTCHA_TARGET[2]) <= CAPTCHA_TOLERANCE
}

// 策略一：getPixelData 全量像素（Scripting 3.3.0）
function findCaptchaPositionFromPixels(image: UIImage): string {
  const pixelData = image.getPixelData()
  const bytes = pixelData?.data.toUint8Array()
  if (!pixelData || !bytes) throw new Error("CAPTCHA_IMAGE_INVALID")

  const { width, height } = pixelData
  if (width < 50 || height < 75 || width > 2_000 || height > 2_000 || bytes.length !== width * height * 4) {
    throw new Error("CAPTCHA_IMAGE_DIMENSIONS_INVALID")
  }
  const matchesTarget = (x: number, y: number): boolean => {
    const offset = (y * width + x) * 4
    return captchaColorMatches(bytes[offset], bytes[offset + 1], bytes[offset + 2])
  }

  // Fixed bounds only. Use five cheap probes before the full 15×75 check so
  // arbitrary images cannot force the expensive inner scan at every pixel.
  for (let y = 0; y < height - CAPTCHA_BLOCK_HEIGHT; y += 1) {
    for (let x = 0; x < width - CAPTCHA_BLOCK_WIDTH; x += 1) {
      if (!matchesTarget(x, y) ||
          !matchesTarget(x + CAPTCHA_BLOCK_WIDTH - 1, y) ||
          !matchesTarget(x, y + CAPTCHA_BLOCK_HEIGHT - 1) ||
          !matchesTarget(x + CAPTCHA_BLOCK_WIDTH - 1, y + CAPTCHA_BLOCK_HEIGHT - 1) ||
          !matchesTarget(x + Math.floor(CAPTCHA_BLOCK_WIDTH / 2), y + Math.floor(CAPTCHA_BLOCK_HEIGHT / 2))) {
        continue
      }
      let found = true
      for (let dy = 0; dy < CAPTCHA_BLOCK_HEIGHT && found; dy += 1) {
        for (let dx = 0; dx < CAPTCHA_BLOCK_WIDTH; dx += 1) {
          if (!matchesTarget(x + dx, y + dy)) {
            found = false
            break
          }
        }
      }
      if (found) return ((x - 26) / width).toFixed(2)
    }
  }
  throw new Error("CAPTCHA_POSITION_NOT_FOUND")
}

// 策略二：pixelColor 单像素稀疏采样（Scripting 3.2.0 若支持该 API；速度稍慢但精确）
function findCaptchaPositionBySampling(image: UIImage): string {
  const width = image.width
  const height = image.height
  if (width < 50 || height < 75 || width > 2_000 || height > 2_000) {
    throw new Error("CAPTCHA_IMAGE_DIMENSIONS_INVALID")
  }
  const matches = (x: number, y: number): boolean => {
    const c = image.pixelColor(x, y)
    if (!c) return false
    return captchaColorMatches(Math.round((c as any).r * 255), Math.round((c as any).g * 255), Math.round((c as any).b * 255))
  }
  // 步长 4 粗扫，命中后向左/上找块左上角，再五点初验 + 全块精验（与 getPixelData 同标准）
  for (let y = 0; y <= height - CAPTCHA_BLOCK_HEIGHT; y += 4) {
    for (let x = 0; x <= width - CAPTCHA_BLOCK_WIDTH; x += 4) {
      if (!matches(x, y)) continue
      let ox = x
      while (ox > 0 && ox > x - 20 && matches(ox - 1, y)) ox--
      let oy = y
      while (oy > 0 && oy > y - 80 && matches(ox, oy - 1)) oy--
      if (!matches(ox + CAPTCHA_BLOCK_WIDTH - 1, oy) ||
          !matches(ox, oy + CAPTCHA_BLOCK_HEIGHT - 1) ||
          !matches(ox + CAPTCHA_BLOCK_WIDTH - 1, oy + CAPTCHA_BLOCK_HEIGHT - 1) ||
          !matches(ox + Math.floor(CAPTCHA_BLOCK_WIDTH / 2), oy + Math.floor(CAPTCHA_BLOCK_HEIGHT / 2))) {
        continue
      }
      // 全块精验：15×75 每个像素都匹配才确认，避免误判导致服务端 422
      let full = true
      for (let dy = 0; dy < CAPTCHA_BLOCK_HEIGHT && full; dy += 1) {
        for (let dx = 0; dx < CAPTCHA_BLOCK_WIDTH; dx += 1) {
          if (!matches(ox + dx, oy + dy)) {
            full = false
            break
          }
        }
      }
      if (full) return ((ox - 26) / width).toFixed(2)
    }
  }
  throw new Error("CAPTCHA_POSITION_NOT_FOUND")
}

async function createAndVerifyCaptcha(mobile: string): Promise<CaptchaChallenge> {
  // 滑动验证随机 x 兜底：首个为固定兼容值，后续为随机候选（每轮轮换起点，避免反复打同一个）
  const candidates: Array<Record<string, string>> = [COMPAT_HEADERS_X]
  for (let i = 0; i < 15; i++) candidates.push(randomHeadersX())
  let cursor = 0

  // 旧版 Scripting（无像素 API）可能因验证码识别降级导致 422：
  // 每轮重新创建验证码（换一张新图）并识别位置，持续重试直到成功；30 秒超时后报错
  const deadline = Date.now() + 30_000
  let lastError: unknown
  while (Date.now() < deadline) {
    let data: { verifyId: string; backGroundImg: string } | undefined
    let headersX = COMPAT_HEADERS_X
    // 每轮最多尝试 3 个候选（从轮换起点开始），减少无效请求
    for (let tried = 0; tried < 3 && !data; tried++) {
      const candidate = candidates[cursor % candidates.length]
      cursor += 1
      try {
        const created = await requestJSON<unknown>("/eadrax-coas/v2/cop/create-captcha", {
          method: "POST",
          headers: candidate,
          body: JSON.stringify({ mobile, brand: "BMW" }),
        })
        const result = requireSuccessData<{ verifyId?: unknown; backGroundImg?: unknown }>(created, "CAPTCHA_CREATE")
        if (typeof result.verifyId !== "string" || typeof result.backGroundImg !== "string") {
          throw new Error("CAPTCHA_CONTRACT_INVALID")
        }
        data = { verifyId: result.verifyId, backGroundImg: result.backGroundImg }
        headersX = candidate
      } catch (error) {
        lastError = error
      }
    }
    if (!data) throw lastError ?? new Error("CAPTCHA_CREATE_REJECTED")

    let position: string
    try {
      position = findCaptchaPosition(data.backGroundImg)
    } catch {
      // 像素识别失败（含 Scripting 3.2.0 无 getPixelData）：退回随机位置尝试提交，不阻塞登录流程
      position = randomCaptchaX()
    }
    try {
      const verified = await requestJSON<unknown>("/eadrax-coas/v2/cop/verify-captcha", {
        method: "POST",
        headers: headersX,
        body: JSON.stringify({ position, verifyId: data.verifyId, mobile }),
      })
      const result = verified as { code?: unknown }
      if (result.code !== 200) throw new Error("CAPTCHA_VERIFY_REJECTED")
      // 验证成功才持久化该风控头，避免未验证的随机 x 被后续 token 刷新复用
      currentHeadersX = headersX
      persistHeadersX()
      return { verifyId: data.verifyId, mobile }
    } catch (error) {
      lastError = error
    }
  }
  // 超时仍失败：若最终错误是 422（旧版 Scripting 验证码识别降级被拒），抛专用码提示用户重试
  if (lastError instanceof Error && lastError.message === "BMW_HTTP_422") {
    throw new Error("CAPTCHA_422_RETRY")
  }
  throw lastError ?? new Error("CAPTCHA_VERIFY_REJECTED")
}

// 滑动验证随机 x：x = 前缀 + md5(uuid) + md5(uuid)，截取 64 位
// 注意：此 key 刻意不接脚本命名空间 —— 风控头在设备上全局唯一更稳（多脚本共用同一验证头）
const HEADERS_X_KEY = "bmw.companion.v2.headersX"

export function uuidv4(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0
    const v = c === "x" ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

function md5Hex(value: string): string {
  return Crypto.md5(dataFromString(value)).toHexString()
}

function randomHeadersX(): Record<string, string> {
  const prefixes = ["x", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "a", "b", "c", "d", "e", "f"]
  const uuid = uuidv4()
  const x = (prefixes[Math.floor(Math.random() * prefixes.length)] + md5Hex(uuidv4()) + md5Hex(uuidv4())).substr(0, 64)
  return { "x-correlation-id": uuid, "bmw-correlation-id": uuid, x }
}

function loadPersistedHeadersX(): Record<string, string> {
  try {
    const saved = Storage.get<Record<string, string>>(HEADERS_X_KEY)
    if (saved && typeof saved.x === "string" && saved.x.length === 64) return saved
  } catch {}
  return COMPAT_HEADERS_X
}

// 当前可用的风控头（含随机兜底结果），登录/刷新共用
let currentHeadersX: Record<string, string> = loadPersistedHeadersX()

function persistHeadersX(): void {
  try {
    Storage.set(HEADERS_X_KEY, currentHeadersX)
  } catch {}
}

function parseLoginGrant(value: unknown): BMWLoginGrant {
  const data = requireSuccessData<RawTokenData>(value, "LOGIN")
  if (typeof data.refresh_token !== "string" || typeof data.gcid !== "string") {
    throw new Error("LOGIN_TOKEN_CONTRACT_INVALID")
  }
  return { refreshToken: data.refresh_token, gcid: data.gcid }
}

async function renewGrant(grant: BMWLoginGrant): Promise<BMWSessionSecrets> {
  const nonce = await requestCompatNonce(grant.gcid, "refresh")
  const value = await requestJSON<RawTokenData>("/eadrax-coas/v2/oauth/token", {
    method: "POST",
    headers: {
      ...currentHeadersX,
      "x-login-nonce": nonce,
    },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(grant.refreshToken)}`,
  })
  if (typeof value.access_token !== "string" || typeof value.refresh_token !== "string") {
    throw new Error("REFRESH_TOKEN_CONTRACT_INVALID")
  }
  return makeSession({
    accessToken: value.access_token,
    refreshToken: value.refresh_token,
    gcid: typeof value.gcid === "string" ? value.gcid : grant.gcid,
    expiresInSeconds: typeof value.expires_in === "number" ? value.expires_in : 3000,
  })
}

export async function loginWithPassword(phone: string, password: string): Promise<BMWSessionSecrets> {
  const mobile = normalizedMobile(phone)
  if (!password || password.length > 256) throw new Error("PASSWORD_INVALID")
  const [captcha, publicKeyResponse] = await Promise.all([
    createAndVerifyCaptcha(mobile),
    requestJSON<unknown>("/eadrax-coas/v1/cop/publickey", { method: "GET" }),
  ])
  // Only disclose the mobile to the compatibility provider after BMW captcha
  // verification succeeds.
  const nonce = await requestCompatNonce(mobile, "login")
  const { verifyId } = captcha
  const publicKey = requireSuccessData<{ value?: unknown }>(publicKeyResponse, "PUBLIC_KEY").value
  if (typeof publicKey !== "string" || publicKey.length > 16_384) throw new Error("PUBLIC_KEY_INVALID")
  const encryptor = new JSEncrypt()
  encryptor.setPublicKey(publicKey)
  const encryptedPassword = encryptor.encrypt(password)
  if (!encryptedPassword) throw new Error("PASSWORD_ENCRYPTION_FAILED")

  const login = await requestJSON<unknown>("/eadrax-coas/v2/login/pwd", {
    method: "POST",
    headers: { ...currentHeadersX, "x-login-nonce": nonce },
    body: JSON.stringify({
      mobile,
      password: encryptedPassword,
      verifyId,
      deviceId: Crypto.md5(dataFromString(mobile)).toHexString(),
    }),
  })
  return renewGrant(parseLoginGrant(login))
}

export async function requestSmsCode(phone: string): Promise<SmsChallenge> {
  const mobile = normalizedMobile(phone)
  const captcha = await createAndVerifyCaptcha(mobile)
  const response = await requestJSON<unknown>("/eadrax-coas/v1/cop/message", {
    method: "POST",
    body: JSON.stringify({
      mobile,
      deviceId: Crypto.md5(dataFromString(mobile.slice(0, 16))).toHexString(),
      verifyId: captcha.verifyId,
    }),
  })
  const data = requireSuccessData<{ otpID?: unknown }>(response, "SMS_REQUEST")
  if (typeof data.otpID !== "string") throw new Error("SMS_CHALLENGE_INVALID")
  return { ...captcha, otpId: data.otpID }
}

export async function loginWithSms(challenge: SmsChallenge, code: string): Promise<BMWSessionSecrets> {
  const otpMsg = code.replace(/\D/g, "")
  if (!/^\d{4,8}$/.test(otpMsg)) throw new Error("SMS_CODE_INVALID")
  const nonce = await requestCompatNonce(challenge.mobile, "login")
  const login = await requestJSON<unknown>("/eadrax-coas/v2/login/sms", {
    method: "POST",
    headers: { ...currentHeadersX, "x-login-nonce": nonce },
    body: JSON.stringify({ mobile: challenge.mobile, otpId: challenge.otpId, otpMsg }),
  })
  return renewGrant(parseLoginGrant(login))
}

export async function renewSession(session: BMWSessionSecrets): Promise<BMWSessionSecrets> {
  return renewGrant({ refreshToken: session.refreshToken, gcid: session.gcid })
}

// 判断错误是否属于「登录凭证失效」（token / refresh_token 被宝马拒绝）。
// 用于：非密码登录 → 提示「登录已过期」；密码登录 → 自动重新登录。
export function isSessionExpiredError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (message === "SESSION_EXPIRED" || message === "SESSION_MISSING") return true
  if (message === "REFRESH_TOKEN_CONTRACT_INVALID" || message === "LOGIN_TOKEN_CONTRACT_INVALID") return true
  return /^BMW_HTTP_(400|401|403|422)$/.test(message)
}

function knownState(value: unknown): KnownState {
  return value === "CLOSED" ? "closed" : value === "OPEN" ? "open" : "unknown"
}

function lockState(value: unknown): LockState {
  return value === "LOCKED" || value === "SECURED" ? "locked" :
    value === "UNLOCKED" ? "unlocked" : "unknown"
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isFinite(number) ? number : undefined
}

// 比官方更敏感的偏低阈值：胎压低于该值（bar）时，即使 BMW 官方未报警也视为偏低
const TIRE_LOW_PRESSURE_BAR = 2.2

function tire(
  value: any,
  options?: { officialLow?: boolean },
): TireState | undefined {
  const current = finiteNumber(value?.status?.currentPressure)
  const target = finiteNumber(value?.status?.targetPressure)
  if (current == null && target == null) return undefined
  const pressureBar = current == null ? undefined : current / 100
  const targetBar = target == null ? undefined : target / 100
  let warning = false
  if (pressureBar != null && pressureBar < TIRE_LOW_PRESSURE_BAR) {
    // 官方可能还未报警，但我们认为偏低
    warning = true
  } else if (current != null && target != null) {
    warning = current < target - 10
  } else if (options?.officialLow) {
    // 官方 checkControlMessages 已报胎压过低 → 跟随官方
    warning = true
  }
  return { pressureBar, targetBar, status: warning ? "warning" : "normal" }
}

const CHECK_TYPE_LABELS: Record<string, string> = {
  TIRE_PRESSURE: "胎压",
  ENGINE_OIL: "机油",
  FUEL: "燃油",
  FUEL_LEVEL: "燃油",
  RANGE: "续航里程",
  OIL_SERVICE: "保养",
  SERVICE: "保养",
  BRAKE_FLUID: "制动液",
  COOLANT: "冷却液",
  COOLANT_LEVEL: "冷却液",
  WASHER_FLUID: "玻璃水",
  WASHER_WATER: "玻璃水",
  BATTERY: "蓄电池",
  VEHICLE_STATUS: "车辆",
  VEHICLE: "车辆",
  DOOR: "车门",
  WINDOW: "车窗",
  ROOF: "天窗",
  TRUNK: "后备箱",
  HOOD: "引擎盖",
  EMISSION: "排放系统",
  EXHAUST: "排气系统",
  LIGHT: "灯光",
  AIR_FILTER: "空气滤芯",
  SPARK_PLUG: "火花塞",
  TIRE: "轮胎",
  AWD: "四驱系统",
  STEERING: "转向系统",
  SUSPENSION: "悬挂系统",
  AIRBAG: "安全气囊",
  SEAT_BELT: "安全带",
  ADBLUE: "尿素",
  DPF: "颗粒捕捉器",
  PARTICLE_FILTER: "颗粒捕捉器",
  DIESEL_PARTICLE_FILTER: "颗粒捕捉器",
}

function rawText(item: any): string {
  const candidates = [
    item?.name,
    item?.title,
    item?.text,
    item?.localizedText,
    item?.description,
    item?.message,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim()
  }
  return ""
}

function checkSeverity(item: any): VehicleCheck["severity"] {
  const severity = String(item?.severity ?? "").trim().toUpperCase()
  if (["HIGH", "HIGHEST", "CRITICAL"].includes(severity)) return "critical"
  return "warning"
}

function checkTitle(item: any): string {
  const text = rawText(item)
  if (text) return text.slice(0, 80)
  const type = String(item?.type ?? "").trim().toUpperCase()
  const typeLabel = CHECK_TYPE_LABELS[type] ?? (type || "车辆")
  const severity = String(item?.severity ?? "").trim().toUpperCase()
  if (["LOW", "LOWEST"].includes(severity)) return `${typeLabel}过低`
  if (["HIGH", "HIGHEST"].includes(severity)) return `${typeLabel}过高`
  if (["MEDIUM", "MIDDLE"].includes(severity)) return `${typeLabel}异常`
  return typeLabel
}

function checkDetail(item: any): string | undefined {
  const text = rawText(item)
  if (text) return text.slice(0, 240)
  const type = String(item?.type ?? "").trim().toUpperCase()
  const typeLabel = CHECK_TYPE_LABELS[type] ?? type
  const severity = String(item?.severity ?? "").trim().toUpperCase()
  const severityLabel =
    ["LOW", "LOWEST"].includes(severity) ? "过低" :
    ["HIGH", "HIGHEST"].includes(severity) ? "过高" :
    ["MEDIUM", "MIDDLE"].includes(severity) ? "异常" : ""
  return typeLabel && severityLabel ? `${typeLabel}${severityLabel}` : undefined
}

// 识别逻辑①：vehicle-data/profile 接口的 driveTrain 直接字段（COMBUSTION / ELECTRIC / HYBRID / MILD_HYBRID）。
// 这是最可靠的驱动类型来源，替代基于车况能源字段的推断。
function driveTypeFromProfile(profile?: Record<string, any> | null): "fuel" | "electric" | "hybrid" | "unknown" {
  const dt = typeof profile?.driveTrain === "string" ? profile.driveTrain.trim().toUpperCase() : ""
  if (!dt) return "unknown"
  // 48V 轻混（MILD_HYBRID / MHEV / 48V）本质是燃油车：不能纯电行驶，按燃油车处理，避免误标混动
  if (/MHEV|MILD_HYBRID|48V/.test(dt)) return "fuel"
  if (/HYBRID|PHEV/.test(dt)) return "hybrid"
  if (/ELECTRIC|BEV/.test(dt)) return "electric"
  if (/COMBUSTION|^CO$|FUEL|ICE|DIESEL|GASOLINE|PETROL/.test(dt)) return "fuel"
  return "unknown"
}

// 48V 轻混平台标记（MILD_HYBRID / MHEV / 48V）：归类燃油车，但 UI 标注“（48V 轻混）”
function isMildHybridProfile(profile?: Record<string, any> | null): boolean {
  const dt = typeof profile?.driveTrain === "string" ? profile.driveTrain.trim().toUpperCase() : ""
  return /MHEV|MILD_HYBRID|48V/.test(dt)
}

// 拉取车辆数据档案（vehicle-data/profile），取 driveTrain 直接字段
async function fetchVehicleProfile(
  session: BMWSessionSecrets,
  vin: string,
  brand: "BMW" | "MINI",
): Promise<Record<string, any> | null> {
  try {
    return await requestJSON<Record<string, any>>("/eadrax-vcs/v5/vehicle-data/profile", {
      method: "GET",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "bmw-vin": vin,
        "x-user-agent": brandUserAgent(brand),
      },
    })
  } catch {
    return null
  }
}

// 充电状态细化：按连接状态 + 接口 chargingStatus 判断（未连接/充电中/已充满）
function chargingState(electric: Record<string, any>): "charging" | "complete" | "disconnected" | "unknown" {
  const status = String(electric.chargingStatus ?? "").toUpperCase()
  if (status === "FINISHED" || status === "CHARGING_FULLY_CHARGED" || status === "FULLY_CHARGED") return "complete"
  if (electric.isChargerConnected === true || status === "CHARGING") return "charging"
  return "disconnected"
}

function normalizeVehicle(
  vehicle: RawVehicle,
  state: Record<string, any>,
  profileType: "fuel" | "electric" | "hybrid" | "unknown",
  mildHybrid = false,
): VehicleSnapshot {
  const vin = typeof vehicle.vin === "string" ? vehicle.vin : ""
  if (!/^[A-HJ-NPR-Z0-9]{17}$/i.test(vin)) throw new Error("VEHICLE_VIN_INVALID")
  const electric = state.electricChargingState
  const fuel = state.combustionFuelLevel
  const batteryPercent = finiteNumber(electric?.chargingLevelPercent)
  const fuelPercent = finiteNumber(fuel?.remainingFuelPercent)
  const level = batteryPercent ?? fuelPercent
  const range = finiteNumber(electric?.range ?? fuel?.range)
  // 能源类型只认两个逻辑：1) profile 的 driveTrain 直接字段；2) 用户手动覆盖（applyEnergyOverride，见 storage）。
  // 不再基于车况能源字段推断，避免纯电车因接口返回空油量对象被误判成混动。
  const energyType = profileType
  const doors = state.doorsState ?? {}
  const windows = state.windowsState ?? {}
  const roof = state.roofState ?? {}
  // 「需要关注」只使用实时、权威的告警：仅保留 HIGH/HIGHEST/CRITICAL 级别的 checkControlMessages。
  // LOW/MEDIUM 多为信息性/历史记录（例如胎压 LOW 但车机未告警），不显示，避免误报。
  const rawChecks = Array.isArray(state.checkControlMessages) ? state.checkControlMessages : []
  const checks: VehicleCheck[] = rawChecks
    .filter(item => ["HIGH", "HIGHEST", "CRITICAL"].includes(String(item?.severity ?? "").trim().toUpperCase()))
    .slice(0, 20)
    .map((item: any, index: number) => ({
      id: String(item?.id ?? item?.type ?? `bmw-check-${index}`),
      severity: checkSeverity(item),
      title: checkTitle(item),
      detail: checkDetail(item),
    }))
  // BMW 接口通常不把「油量低」作为 checkControlMessage 返回，本地按油量阈值补一条，
  // 让「需要关注」如实反映油量过低（油车/混动且油量 < 10%）。
  if (!electric && level != null && level < 10 &&
      !checks.some(check => /FUEL|RANGE|油量|燃油|续航/.test(`${check.id}${check.title}`))) {
    checks.push({
      id: "FUEL_LEVEL_LOW",
      severity: "warning",
      title: "油量过低",
      detail: `当前油量 ${Math.round(level)}%，建议尽快加油`,
    })
  }
  // 胎压状态只跟随高级别胎压告警（LOW 级是信息提示，车机不告警，避免误标）
  const pressureLow = rawChecks.some(item => {
    const severity = String(item?.severity ?? "").trim().toUpperCase()
    return ["HIGH", "HIGHEST", "CRITICAL"].includes(severity) &&
      String(item?.type ?? item?.id ?? "").toUpperCase().includes("TIRE_PRESSURE")
  })
  const tireRaw = state.tireState as Record<string, any> | undefined
  const tires = tireRaw ? {
    frontLeft: tire(tireRaw.frontLeft, { officialLow: pressureLow }),
    frontRight: tire(tireRaw.frontRight, { officialLow: pressureLow }),
    rearLeft: tire(tireRaw.rearLeft, { officialLow: pressureLow }),
    rearRight: tire(tireRaw.rearRight, { officialLow: pressureLow }),
  } : undefined
  const now = new Date().toISOString()
  const coordinates = state.location?.coordinates
  const latitude = finiteNumber(coordinates?.latitude)
  const longitude = finiteNumber(coordinates?.longitude)
  // BMW 后台返回的坐标已是纠正过的，直接使用，不做坐标系转换
  const location = latitude != null && longitude != null &&
    latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180
    ? {
        latitude,
        longitude,
        address: typeof state.location?.address?.formatted === "string"
          ? state.location.address.formatted.slice(0, 160) : undefined,
        observedAt: typeof state.location?.lastUpdatedAt === "string" ? state.location.lastUpdatedAt : undefined,
      }
    : undefined

  // 充电状态：见顶部 chargingState（连接状态 + chargingStatus）
  return {
    schemaVersion: 1,
    localVehicleId: `bmw-${Crypto.sha256(dataFromString(vin)).toHexString().slice(0, 12)}`,
    vin,
    identity: {
      displayName: [vehicle.brand, vehicle.model].filter(value => typeof value === "string").join(" ") || "BMW",
      brand: typeof vehicle.brand === "string" ? vehicle.brand : "BMW",
      model: typeof vehicle.model === "string" ? vehicle.model : undefined,
      plateMasked: typeof vehicle.licensePlate === "string" && vehicle.licensePlate.length > 2
        ? `${vehicle.licensePlate.slice(0, 1)}***${vehicle.licensePlate.slice(-1)}` : undefined,
      plate: typeof vehicle.licensePlate === "string" ? vehicle.licensePlate : undefined,
    },
    energy: {
      type: energyType,
      levelPercent: level != null && level >= 0 && level <= 100 ? level : undefined,
      fuelPercent: fuelPercent != null && fuelPercent >= 0 && fuelPercent <= 100 ? fuelPercent : undefined,
      batteryPercent: batteryPercent != null && batteryPercent >= 0 && batteryPercent <= 100 ? batteryPercent : undefined,
      remainingLiters: finiteNumber(fuel?.remainingFuelLiters),
      rangeKm: range != null && range >= 0 ? range : undefined,
      mildHybrid,
    },
    mileageKm: finiteNumber(state.currentMileage),
    driving: state.pwf === "DRIVING",
    access: {
      lock: lockState(doors.combinedSecurityState),
      doors: knownState(doors.combinedState),
      windows: knownState(windows.combinedState),
      roof: knownState(roof.roofState),
      hood: knownState(doors.hood),
      trunk: knownState(doors.trunk),
      doorStates: {
        leftFront: knownState(doors.leftFront),
        leftRear: knownState(doors.leftRear),
        rightFront: knownState(doors.rightFront),
        rightRear: knownState(doors.rightRear),
      },
      windowStates: {
        leftFront: knownState(windows.leftFront),
        leftRear: knownState(windows.leftRear),
        rightFront: knownState(windows.rightFront),
        rightRear: knownState(windows.rightRear),
      },
    },
    tires,
    charging: electric ? {
      state: chargingState(electric),
      estimatedCompletionAt: typeof electric.chargingEndTime === "string" ? electric.chargingEndTime : undefined,
      targetPercent: finiteNumber(electric.chargingTarget),
    } : undefined,
    location,
    checks,
    vehicleObservedAt: typeof state.lastUpdatedAt === "string" ? state.lastUpdatedAt : undefined,
    fetchedAt: now,
    cachedAt: now,
    source: "network",
  }
}

export interface MaintenanceItem {
  type: string
  name: string
  dateTime?: string
  mileageKm?: number
  status: string
}

// 拉取保养计划（CBS）：eadrax-seamlead/api/v1/demands 的 cbs 数组
async function fetchMaintenance(
  session: BMWSessionSecrets,
  vin: string,
  brand: "BMW" | "MINI",
): Promise<MaintenanceItem[]> {
  try {
    const response = await requestJSON<{ cbs?: Array<Record<string, any>> }>(
      "/eadrax-seamlead/api/v1/demands",
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          "bmw-vin": vin,
          "x-user-agent": brandUserAgent(brand),
        },
      },
    )
    const cbs = Array.isArray(response?.cbs) ? response.cbs : []
    return cbs.map(item => ({
      type: typeof item.type === "string" ? item.type : "",
      name: typeof item.name === "string" ? item.name : item.type,
      dateTime: typeof item.dateTime === "string" ? item.dateTime : undefined,
      mileageKm: finiteNumber(item.mileage),
      status: typeof item.status === "string" ? item.status : "",
    }))
  } catch {
    return []
  }
}

// 把「需要保养/已到期」的 CBS 保养项转成「需要关注」条目：
// 仅当状态非正常（status ≠ OK）或按日期/里程已过期时才提醒，不做“即将到期”猜测，避免误报。
function buildMaintenanceChecks(items: MaintenanceItem[]): VehicleCheck[] {
  const now = Date.now()
  const checks: VehicleCheck[] = []
  for (const item of items) {
    const status = (item.status || "").trim().toUpperCase()
    const notOk = status !== "" && status !== "OK" && status !== "NORMAL"
    const dueAt = item.dateTime ? Date.parse(item.dateTime) : NaN
    const overdueByDate = Number.isFinite(dueAt) && dueAt < now
    const overdueByMileage = item.mileageKm != null && item.mileageKm <= 0
    if (!notOk && !overdueByDate && !overdueByMileage) continue
    const overdue = overdueByDate || overdueByMileage
    const detailParts: string[] = []
    if (item.dateTime) detailParts.push(`最迟 ${item.dateTime.slice(0, 10)}`)
    if (item.mileageKm != null) detailParts.push(`剩余 ${item.mileageKm} km`)
    checks.push({
      id: `MAINTENANCE_${item.type || "ITEM"}`,
      severity: "warning",
      title: overdue ? `${item.name}已到期` : `${item.name}需要保养`,
      detail: detailParts.length ? detailParts.join(" · ") : undefined,
    })
  }
  return checks
}

interface ConsumptionInfo {
  value: number | string
  unit: string
  lastTrip?: string
  monthly?: string
}

// 读取接口现成的平均油耗字段（不推算）
function consumptionRate(obj: Record<string, any> | undefined): number | undefined {
  return finiteNumber(obj?.averageConsumption)
}

// Mirrors the reference widget's sustainability() call:
// GET /eadrax-suscs/v1/vehicles/sustainability with bmw-vin + x-gcid headers.
async function fetchConsumption(
  session: BMWSessionSecrets,
  vin: string,
  fuelType: "fuel" | "electric" | "hybrid" | "unknown",
  brand: "BMW" | "MINI" = "BMW",
): Promise<ConsumptionInfo | undefined> {
  try {
    const response = await requestJSON<unknown>("/eadrax-suscs/v1/vehicles/sustainability", {
      method: "GET",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "bmw-vin": vin,
        "x-gcid": session.gcid,
        "x-user-agent": brandUserAgent(brand),
      },
    })
    const result = response as {
      status?: unknown
      efficiencyStatisticsKpi?: { value?: unknown; unit?: unknown }
      widget?: {
        lastTrip?: {
          fuelConsumption?: Record<string, any>
          electricConsumption?: Record<string, any>
        }
        monthly?: Record<string, any>
      }
    }
    if (result?.status !== "Success" || !result.widget) return undefined
    const widget = result.widget
    const electric = fuelType === "electric"
    const round = (value: number) => Math.round(value * 10) / 10

    // 每种类别取接口现成的平均字段；油耗/电耗分别处理
    const build = (obj: Record<string, any> | undefined, unit: string): string | undefined => {
      const num = consumptionRate(obj)
      if (num == null || num <= 0) return undefined
      return `${round(num)} ${unit}`
    }
    const lastFuel = build(widget.lastTrip?.fuelConsumption, electric ? "kWh/100km" : "L/100km")
    const lastElec = build(widget.lastTrip?.electricConsumption, "kWh/100km")
    const monFuel = build(widget.monthly?.totalCombustionConsumption, electric ? "kWh/100km" : "L/100km")
    const monElec = build(widget.monthly?.totalElectricConsumption, "kWh/100km")

    // 上次行程（默认展示）：燃油+电耗并存则合并，缺省显示可用的
    const lastText = [lastFuel, lastElec].filter(Boolean).join(" · ") || undefined
    // 本月平均
    const monthText = [monFuel, monElec].filter(Boolean).join(" · ") || undefined

    const primary = lastText ?? monthText
    if (!primary) return undefined
    return { value: primary, unit: "", lastTrip: lastText, monthly: monthText }
  } catch (error) {
    console.warn("sustainability unavailable:", error instanceof Error ? error.message : String(error))
    return undefined
  }
}

export interface VehicleListItem {
  vin: string
  brand: "BMW" | "MINI"
  model: string
  licensePlate?: string
  // 是否已开通互联驾驶（未开通的车辆无法获取车况，选择时需提示）
  connected: boolean
}

// 同时拉取宝马和 MINI 的车辆条目（x-user-agent 品牌标识决定接口返回哪个品牌）
async function fetchVehicleEntries(
  session: BMWSessionSecrets,
  brand: "BMW" | "MINI",
): Promise<Array<{ vin: string; brand: "BMW" | "MINI"; vehicle: RawVehicle; connected: boolean }>> {
  const vehicles = await requestJSON<{
    mappingInfos?: Array<{
      vin?: unknown
      cnData?: RawVehicle
      isAssociated?: unknown
      vehicleMappingType?: unknown
    }>
  }>(
    "/eadrax-vcs/v5/vehicle-list",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "x-user-agent": brandUserAgent(brand),
      },
      body: "{}",
    },
  )
  const entries: Array<{ vin: string; brand: "BMW" | "MINI"; vehicle: RawVehicle; connected: boolean }> = []
  for (const entry of vehicles.mappingInfos ?? []) {
    const cn = entry.cnData ?? (entry as RawVehicle | undefined)
    const vin = typeof entry?.vin === "string" ? entry.vin : typeof cn?.vin === "string" ? cn.vin : ""
    if (!vin) continue
    // 已连接判断：任一正向信号（vehicleMappingType=CONNECTED / isAssociated / cdActiveStatus=ACTIVATED）即视为可用，
    // 避免部分账号返回字段差异导致已开通互联驾驶的车辆被误判为未连接（仅影响选择时的弹窗提示）
    const connected = entry.vehicleMappingType === "CONNECTED" ||
      entry.isAssociated === true ||
      cn?.cdActiveStatus === "ACTIVATED"
    entries.push({
      vin,
      brand,
      vehicle: cn ? { ...cn, vin } : ({ ...(entry as RawVehicle), vin } as RawVehicle),
      connected,
    })
  }
  return entries
}

// 同时拉取两品牌车辆条目（带 15 秒短缓存：登录后「拉快照 + 拉列表」连发时避免重复请求）
let entriesCache: { at: number; data: Array<{ vin: string; brand: "BMW" | "MINI"; vehicle: RawVehicle; connected: boolean }> } | null = null
const ENTRIES_CACHE_MS = 15_000

async function fetchAllVehicleEntries(
  session: BMWSessionSecrets,
): Promise<Array<{ vin: string; brand: "BMW" | "MINI"; vehicle: RawVehicle; connected: boolean }>> {
  if (entriesCache && Date.now() - entriesCache.at < ENTRIES_CACHE_MS) return entriesCache.data
  const [bmw, mini] = await Promise.all([
    fetchVehicleEntries(session, "BMW"),
    fetchVehicleEntries(session, "MINI"),
  ])
  const data = [...bmw, ...mini]
  entriesCache = { at: Date.now(), data }
  return data
}

export async function fetchVehicleList(session: BMWSessionSecrets): Promise<VehicleListItem[]> {
  const items: VehicleListItem[] = []
  const seen = new Set<string>()
  for (const entry of await fetchAllVehicleEntries(session)) {
    const upper = entry.vin.toUpperCase()
    if (seen.has(upper)) continue
    seen.add(upper)
    items.push({
      vin: entry.vin,
      brand: entry.brand,
      model: typeof entry.vehicle.model === "string" ? entry.vehicle.model : "",
      licensePlate: typeof entry.vehicle.licensePlate === "string" ? entry.vehicle.licensePlate : undefined,
      connected: entry.connected,
    })
  }
  return items
}

export async function fetchFirstVehicleSnapshot(
  session: BMWSessionSecrets,
  targetVin?: string,
): Promise<VehicleSnapshot> {
  const allEntries = await fetchAllVehicleEntries(session)
  let selected = allEntries[0]
  if (targetVin && allEntries.length > 0) {
    const matched = allEntries.find(candidate => candidate.vin.toUpperCase() === targetVin.toUpperCase())
    if (matched) selected = matched
  }
  if (!selected) throw new Error("VEHICLE_LIST_EMPTY")
  const { vin, brand, vehicle } = selected
  // state / profile / maintenance 互相独立，并行拉取（非关键接口失败不影响主流程）
  const [stateResponse, profile, maintenance] = await Promise.all([
    requestJSON<{ state?: Record<string, any> }>("/eadrax-vcs/v4/vehicles/state", {
      method: "GET",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "bmw-vin": vin,
        "x-user-agent": brandUserAgent(brand),
      },
    }),
    // 识别逻辑①：profile 的 driveTrain 直接字段（取不到时返回 unknown，交给用户手动覆盖兑底）
    fetchVehicleProfile(session, vin, brand),
    fetchMaintenance(session, vin, brand),
  ])
  if (!stateResponse.state || typeof stateResponse.state !== "object") throw new Error("VEHICLE_STATE_INVALID")
  const snapshot = applyEnergyOverride(
    normalizeVehicle(vehicle, stateResponse.state, driveTypeFromProfile(profile), isMildHybridProfile(profile)),
  )
  const consumption = await fetchConsumption(session, vin, snapshot.energy.type, brand)
  if (consumption) {
    snapshot.energy.consumption = consumption.value
    snapshot.energy.consumptionUnit = consumption.unit
    if (consumption.lastTrip != null) snapshot.energy.consumptionLastTrip = consumption.lastTrip
    if (consumption.monthly != null) snapshot.energy.consumptionMonthly = consumption.monthly
  }
  // 保养提醒：即将到期/已到期的 CBS 保养项加入「需要关注」
  const maintenanceChecks = buildMaintenanceChecks(maintenance)
  if (maintenanceChecks.length > 0) {
    snapshot.checks = [...snapshot.checks, ...maintenanceChecks]
  }
  return snapshot
}

// 官方车辆实拍图缓存路径（App Group，按 VIN 命名；组件与车况页共用，避免每次渲染重新下载）
export function carImageCachePath(vin: string): string {
  return `${FileManager.appGroupDocumentsDirectory}/car-image-${vin.toUpperCase()}.png`
}

// 同步读缓存的车辆实拍图（无网络请求，组件/车况页渲染时优先用）
export function loadCachedCarImage(snapshot: VehicleSnapshot): UIImage | null {
  // 用户自定义车辆图优先（已下载并保存在 App Group，无需网络）
  const custom = loadCustomCarImage()
  if (custom) return custom
  try {
    if (!snapshot.vin) return null
    return UIImage.fromFile(carImageCachePath(snapshot.vin))
  } catch {
    return null
  }
}

// 官方车辆图片：需要 VIN + 有效 token（Keychain）。拉取成功后写入本地缓存。
// 用于车况页顶部卡片与桌面组件展示车辆实拍图。
export async function fetchOfficialCarImage(snapshot: VehicleSnapshot): Promise<UIImage | null> {
  try {
    const session = loadSession()
    if (!session || !snapshot.vin) return null
    let usable = session
    if (Date.parse(session.accessTokenExpiresAt) <= Date.now() + 60_000) {
      usable = await renewSession(session)
      saveSession(usable)
    }
    const url =
      `${BMW_HOST}/eadrax-ics/v3/presentation/vehicles/${encodeURIComponent(snapshot.vin)}/images?carView=VehicleStatus`
    const brand = snapshot.identity.brand?.toLowerCase() === "mini" ? "MINI" : "BMW"
    const response = await fetch(url, {
      method: "GET",
      headers: { ...BMW_HEADERS, "x-user-agent": brandUserAgent(brand), authorization: `Bearer ${usable.accessToken}` },
      timeout: 12,
      handleRedirect: async request => (request.url.startsWith(BMW_HOST) ? request : null),
      debugLabel: "official car image",
    })
    if (!response.ok) return null
    const data = await response.data()
    if (!data || data.size === 0) return null
    try { FileManager.writeAsDataSync(carImageCachePath(snapshot.vin), data) } catch {}
    return UIImage.fromData(data)
  } catch (error) {
    console.warn("official car image unavailable:", error instanceof Error ? error.message : String(error))
    return null
  }
}

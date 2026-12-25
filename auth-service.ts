import { fetch } from "scripting"
import { createCipheriv } from "node:crypto"
import { BIMMER_API_HOST, BMW_HOST } from "./compat-config"
import { scriptKeyNamespace } from "./storage"

// —— 登录：Bimmer 3.0.1 匿名 Approov + 直连 BMW 官方 ——
// 登录、发送短信、刷新 token 都直接请求 myprofile.bmw.com.cn；
// 只有获取匿名 Approov 风控 token 时才连接 projectb-api.widgetc.cn，
// 该请求不包含手机号、短信验证码或 BMW 登录凭证。
// 旧版第三方服务（106.53.206.145）不再参与登录。

const BIMMER_APP_VERSION = "3.0.1"
const BIMMER_APP_VERSION_CODE = "3000101"
const BIMMER_BOOT_PATH = `/v1/app/boot?platform=android&version=${BIMMER_APP_VERSION}&versionCode=${BIMMER_APP_VERSION_CODE}`
const BIMMER_APPROOV_PATH = "/v1/mybmw/approov"
const BIMMER_HTTP_UA = "okhttp/4.12.0"
const BMW_LOGIN_UA = "android(29);bmw;6.11.1(56327);cn"
const BMW_LOGIN_VERSION_NAME = "6.11.1"
const BMW_LOGIN_VERSION_CODE = 56327
// 从 Bimmer 3.0.1 APK 还原；仅用于计算 Approov 请求签名和响应解密。
const APPROOV_READ_KEY = "pb-approov-read-QmkXdr23EUybw3yjKp0Gv8ICup8"
// boot 接口不可用时的最后兜底 x / correlation-id 对
const FALLBACK_X_PAIR = "2cbf8bfb3e1dcbb5951d2d0421476879de1695df0d1a26e560e494ff04e12f5c;292255a6-e6e7-4d3a-a22e-c0a47b7b144f"

export interface AuthServiceGrant {
  refreshToken: string
  gcid: string
  accessToken?: string
  expiresInSeconds?: number
}

export interface AuthServiceTokens {
  accessToken: string
  refreshToken?: string
  expiresInSeconds?: number
}

interface RawTokenData {
  access_token?: unknown
  refresh_token?: unknown
  gcid?: unknown
  expires_in?: unknown
}

interface BimmerXPair {
  x: string
  correlationId: string
}

// —— 同意记录 ——
const NS = scriptKeyNamespace()
export const LOGIN_CONSENT_KEY = `bmw.companion.v2.${NS}.nonceConsent`
const SHARED = { shared: true }

export function getLoginDisclosure(): { providerId: string; host: string; message: string } {
  return {
    providerId: "bimmer-approov",
    host: BIMMER_API_HOST,
    message:
      "登录与刷新 token 需要向 Bimmer（projectb-api.widgetc.cn，非 BMW 官方）请求匿名 Approov 风控 token；该请求不会发送手机号、短信验证码或 BMW 登录凭证。手机号、短信验证码、登录与刷新请求直接发送给宝马官方。Bimmer 接口仍能看到 IP 与请求元数据。",
  }
}

export interface LoginConsentRecord {
  schemaVersion: 1
  providerId: string
  disclosureVersion: 2
  acceptedAt: string
  acceptedHost: string
  dataClasses: ["ip-and-request-metadata"]
}

export function loadLoginConsent(): LoginConsentRecord | null {
  const disclosure = getLoginDisclosure()
  const value = Storage.get<LoginConsentRecord>(LOGIN_CONSENT_KEY, SHARED)
  if (!value ||
      value.schemaVersion !== 1 ||
      value.providerId !== disclosure.providerId ||
      value.disclosureVersion !== 2 ||
      value.acceptedHost !== disclosure.host) return null
  return value
}

export function grantLoginConsent(): LoginConsentRecord {
  const disclosure = getLoginDisclosure()
  const record: LoginConsentRecord = {
    schemaVersion: 1,
    providerId: disclosure.providerId,
    disclosureVersion: 2,
    acceptedAt: new Date().toISOString(),
    acceptedHost: disclosure.host,
    dataClasses: ["ip-and-request-metadata"],
  }
  Storage.set(LOGIN_CONSENT_KEY, record, SHARED)
  return record
}

// —— 通用工具 ——
function dataFromString(value: string): Data {
  const data = Data.fromString(value)
  if (!data) throw new Error("DATA_ENCODING_FAILED")
  return data
}

function randInt(n: number): number {
  return Math.floor(Math.random() * n)
}

function randStr(size: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz1234567890"
  let s = ""
  for (let i = 0; i < size; i++) s += alphabet.charAt(randInt(36))
  return s
}

// 返回 byteCount 字节对应的十六进制（长度 = byteCount * 2）
function randomHex(byteCount: number): string {
  let s = ""
  for (let i = 0; i < byteCount * 2; i++) s += randInt(16).toString(16)
  return s
}

function hmacHex(key: string, message: string): string {
  return Crypto.hmacSHA256(dataFromString(message), dataFromString(key)).toHexString()
}

function hmacBytes(key: string, message: string): Data {
  return Crypto.hmacSHA256(dataFromString(message), dataFromString(key))
}

// —— Bimmer boot 的 x / correlation-id 对 ——
let xPairCache: { pair: BimmerXPair; expiresAt: number } | null = null

function fallbackXPair(): BimmerXPair {
  const idx = FALLBACK_X_PAIR.indexOf(";")
  return { x: FALLBACK_X_PAIR.slice(0, idx), correlationId: FALLBACK_X_PAIR.slice(idx + 1) }
}

async function getBimmerXPair(): Promise<BimmerXPair> {
  const now = Date.now()
  if (xPairCache && now < xPairCache.expiresAt) return xPairCache.pair
  try {
    const response = await fetch(`${BIMMER_API_HOST}${BIMMER_BOOT_PATH}`, {
      headers: { "x-app-version": BIMMER_APP_VERSION, "user-agent": BIMMER_HTTP_UA },
      timeout: 15,
      debugLabel: "Bimmer boot",
    })
    if (response.ok) {
      const text = await response.text()
      const value = JSON.parse(text) as { xList?: unknown }
      const list = value?.xList
      if (Array.isArray(list)) {
        for (const item of list) {
          if (typeof item !== "string") continue
          const idx = item.indexOf(";")
          if (idx <= 0 || idx >= item.length - 1) continue
          const pair = { x: item.slice(0, idx), correlationId: item.slice(idx + 1) }
          xPairCache = { pair, expiresAt: now + 30 * 60_000 }
          return pair
        }
      }
    }
  } catch (error) {
    console.warn("Bimmer boot 获取失败，使用备用风控头：", error instanceof Error ? error.message : String(error))
  }
  const pair = fallbackXPair()
  xPairCache = { pair, expiresAt: now + 5 * 60_000 }
  return pair
}

// —— Bimmer 匿名 Approov token（约 60 秒有效） ——
let approovCache: { token: string; expiresAt: number } | null = null

async function getBimmerApproovToken(): Promise<string> {
  const now = Date.now()
  if (approovCache && now < approovCache.expiresAt - 5_000) return approovCache.token

  const timestamp = String(now)
  const random = randomHex(16)
  const signature = hmacHex(APPROOV_READ_KEY, `GET\n/mybmw/approov\n${timestamp}\n${random}`)
  let response: Awaited<ReturnType<typeof fetch>>
  try {
    response = await fetch(`${BIMMER_API_HOST}${BIMMER_APPROOV_PATH}`, {
      headers: {
        "x-pb-ts": timestamp,
        "x-pb-rnd": random,
        "x-pb-sign": signature,
        "user-agent": BIMMER_HTTP_UA,
        "accept": "application/json",
      },
      timeout: 15,
      debugLabel: "Bimmer Approov",
    })
  } catch {
    throw new Error("BIMMER_APPROOV_UNREACHABLE")
  }
  if (!response.ok) throw new Error(`BIMMER_APPROOV_HTTP_${response.status}`)
  const text = await response.text()
  let payload: { data?: unknown; expiresAt?: unknown } | null = null
  try {
    payload = JSON.parse(text) as { data?: unknown; expiresAt?: unknown }
  } catch {
    throw new Error("BIMMER_APPROOV_RESPONSE_INVALID")
  }
  if (!payload || typeof payload.data !== "string" || !payload.data) {
    throw new Error("BIMMER_APPROOV_RESPONSE_INVALID")
  }

  const blob = Data.fromBase64String(payload.data)
  if (!blob) throw new Error("BIMMER_APPROOV_DECRYPT_FAILED")
  const responseKey = hmacBytes(APPROOV_READ_KEY, `resp\n${timestamp}\n${random}`)
  const plain = Crypto.decryptAESGCM(blob, responseKey)
  if (!plain) throw new Error("BIMMER_APPROOV_DECRYPT_FAILED")
  const token = plain.toRawString()
  if (!token) throw new Error("BIMMER_APPROOV_DECRYPT_FAILED")

  const expiresAt = Number(payload.expiresAt)
  approovCache = {
    token,
    expiresAt: Number.isFinite(expiresAt) && expiresAt > now ? expiresAt : now + 50_000,
  }
  return token
}

// —— BMW 登录接口公共头 ——
function bmwLoginHeaders(approov: string, pair: BimmerXPair, extra?: Record<string, string>): Record<string, string> {
  return {
    "Content-Type": "application/json; charset=utf-8",
    // 必须有 Accept，否则 create-captcha 返回 406
    "Accept": "application/json, text/plain, */*",
    "user-agent": "Dart/3.3 (dart:io)",
    "x-user-agent": BMW_LOGIN_UA,
    "accept-language": "zh-CN",
    "x-raw-locale": "zh-CN",
    "approov-token": approov,
    "x": pair.x,
    "x-correlation-id": pair.correlationId,
    "bmw-correlation-id": pair.correlationId,
    "x-cluster-use-mock": "never",
    "bmw-is-demo-mode-active": "false",
    "24-hour-format": "false",
    "bmw-theme": "bmwChinaDark",
    "bmw-units-preferences": "d=KM;v=L",
    ...extra,
  }
}

async function bmwLoginRequest(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<unknown> {
  const [approov, pair] = await Promise.all([getBimmerApproovToken(), getBimmerXPair()])
  const headers = bmwLoginHeaders(approov, pair, init.headers)
  let response: Awaited<ReturnType<typeof fetch>>
  try {
    response = await fetch(`${BMW_HOST}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
      timeout: 25,
      debugLabel: `BMW ${path}`,
    })
  } catch {
    throw new Error("BIMMER_BMW_UNREACHABLE")
  }
  const text = await response.text()
  if (text.length > 2_000_000) throw new Error("BMW_RESPONSE_TOO_LARGE")
  let value: unknown = null
  try {
    value = JSON.parse(text)
  } catch {
    // 留给调用方按 HTTP 状态给出可读错误
  }
  if (!response.ok) {
    const description = (value as { description?: unknown } | null)?.description
    const error = new Error(`BMW_HTTP_${response.status}`) as Error & { serverMessage?: string }
    if (typeof description === "string" && description.trim()) {
      error.serverMessage = description.trim().slice(0, 200)
      console.warn(`BMW HTTP ${response.status} @ ${path}:`, error.serverMessage)
    }
    throw error
  }
  if (value == null) throw new Error(`BMW_NON_JSON_${response.status}`)
  return value
}

function requireSuccessData<T>(value: unknown, operation: string): T {
  const result = value as { code?: unknown; data?: unknown; error?: unknown; description?: unknown }
  if (result?.code !== 200 || result.error === true || result.data == null) {
    const error = new Error(`${operation}_REJECTED`) as Error & { serverMessage?: string }
    if (typeof result?.description === "string" && result.description.trim()) {
      error.serverMessage = result.description.trim().slice(0, 200)
    }
    throw error
  }
  return result.data as T
}

// —— 滑块验证码：找缺口（均匀浅色 #DBE5DC 的最大连通域），position = 左边缘 / 背景宽度 ——
function findCaptchaPosition(backgroundBase64: string): string {
  if (backgroundBase64.length > 2_000_000) throw new Error("CAPTCHA_IMAGE_TOO_LARGE")
  const image = UIImage.fromBase64String(backgroundBase64)
  if (!image) throw new Error("CAPTCHA_IMAGE_INVALID")
  const pixelData = image.getPixelData()
  if (!pixelData) throw new Error("CAPTCHA_IMAGE_INVALID")
  const bytes = pixelData.data.toUint8Array()
  if (!bytes) throw new Error("CAPTCHA_IMAGE_INVALID")
  const width = pixelData.width
  const height = pixelData.height
  if (width < 50 || height < 50 || width > 2_000 || height > 2_000 || bytes.length !== width * height * 4) {
    throw new Error("CAPTCHA_IMAGE_DIMENSIONS_INVALID")
  }

  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const r = bytes[i], g = bytes[i + 1], b = bytes[i + 2]
      if (Math.abs(r - 219) < 8 && Math.abs(g - 229) < 8 && Math.abs(b - 220) < 8) {
        mask[y * width + x] = 1
      }
    }
  }
  const seen = new Uint8Array(width * height)
  const stack: number[] = []
  let best: { count: number; minX: number; minY: number; w: number; h: number } | null = null
  for (let idx = 0; idx < mask.length; idx++) {
    if (!mask[idx] || seen[idx]) continue
    stack.length = 0
    stack.push(idx)
    seen[idx] = 1
    let count = 0
    let minX = width, maxX = -1, minY = height, maxY = -1
    while (stack.length) {
      const cur = stack.pop() as number
      const y = Math.floor(cur / width)
      const x = cur % width
      count++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      const neighbors = [cur - 1, cur + 1, cur - width, cur + width]
      for (const n of neighbors) {
        if (n < 0 || n >= mask.length || seen[n] || !mask[n]) continue
        if (Math.abs((n % width) - x) > 1) continue
        seen[n] = 1
        stack.push(n)
      }
    }
    const cw = maxX - minX + 1
    const ch = maxY - minY + 1
    if (count > 2000 && ch >= 70 && ch <= 115 && cw >= 70 && cw <= 115 && (!best || count > best.count)) {
      best = { count, minX, minY, w: cw, h: ch }
    }
  }
  if (!best) throw new Error("CAPTCHA_POSITION_NOT_FOUND")
  return (best.minX / width).toFixed(4)
}

async function createAndVerifyCaptcha(mobile: string): Promise<string> {
  const deadline = Date.now() + 45_000
  let lastError: unknown = null
  let attempts = 0
  while (Date.now() < deadline && attempts < 4) {
    attempts++
    try {
      const created = await bmwLoginRequest("/eadrax-coas/v2/cop/create-captcha", {
        method: "POST",
        body: JSON.stringify({ mobile, brand: "BMW" }),
      })
      const data = requireSuccessData<{ verifyId?: unknown; backGroundImg?: unknown }>(created, "CAPTCHA_CREATE")
      if (typeof data.verifyId !== "string" || typeof data.backGroundImg !== "string") {
        throw new Error("CAPTCHA_CONTRACT_INVALID")
      }
      const position = findCaptchaPosition(data.backGroundImg)
      const verified = await bmwLoginRequest("/eadrax-coas/v2/cop/verify-captcha", {
        method: "POST",
        body: JSON.stringify({ mobile, position, verifyId: data.verifyId }),
      })
      const verifyResult = verified as { code?: unknown; error?: unknown; description?: unknown }
      if (verifyResult?.code !== 200 || verifyResult.error === true) {
        throw new Error("CAPTCHA_VERIFY_REJECTED")
      }
      return data.verifyId
    } catch (error) {
      lastError = error
      console.warn("滑块验证失败，重试：", error instanceof Error ? error.message : String(error))
    }
  }
  throw lastError instanceof Error ? lastError : new Error("CAPTCHA_VERIFY_REJECTED")
}

function randomDeviceId(): string {
  const chars = "0123456789ABCDEF"
  let s = ""
  for (let i = 0; i < 16; i++) s += chars.charAt(randInt(16))
  return s
}

// —— x-login-nonce（复刻 Bimmer 3.0.1 的 PbMyBMWAuth.loginNonce） ——
const MIRROR_LOWER = "MZVTWOUQEFNPBKDRIYJLSGAXCH".toLowerCase()

function mirrorNibble(s: string): string {
  const c = s.charAt(3)
  let table: string
  if (c >= "0" && c <= "9") table = "8651049237"
  else if (c >= "A" && c <= "Z") table = "MZVTWOUQEFNPBKDRIYJLSGAXCH"
  else table = MIRROR_LOWER
  const idx = table.indexOf(c)
  const repl = idx >= 0 ? table.charAt(table.length - 1 - idx) : ""
  return s.substring(0, 3) + repl + s.substring(4)
}

function httpDate(ms: number): string {
  const d = new Date(ms)
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]
  const p = (n: number) => String(n).padStart(2, "0")
  return `${wd}, ${p(d.getUTCDate())} ${mon} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT`
}

function computeLoginNonce(
  source: string,
  versionName = BMW_LOGIN_VERSION_NAME,
  versionCode = BMW_LOGIN_VERSION_CODE,
  now = Date.now(),
): string {
  if (source.length <= 3) return ""
  const k = randStr(16)
  const iv = randStr(16)
  let pass = ""
  for (let i = 0; i < 8; i++) {
    const digit = i === 0 || i === 3 || i === 7
    pass += digit
      ? "123456789".charAt(randInt(9))
      : "abcdefghijklmnopqrstuvwxyz1234567890".charAt(randInt(36))
  }
  const cipher = createCipheriv("aes-128-cbc", (Buffer as any).from(k, "utf8"), (Buffer as any).from(iv, "utf8"))
  const ciphertext = Buffer.concat([
    cipher.update((Buffer as any).from(`${source}#${httpDate(now)}#${pass}`, "utf8")),
    cipher.final(),
  ])
  const ctHex = ciphertext.toString("hex")
  const a = mirrorNibble(k.substring(8)) + iv.substring(0, 8)
  const b = mirrorNibble(k.substring(0, 8)) + iv.substring(8)
  const md5 = Crypto.md5(dataFromString(source)).toHexString()
  const pre = a + "a" + md5 + versionName + source.slice(-4) + b
  const shaHex = Crypto.sha256(dataFromString(pre)).toHexString()
  const index = versionCode % 64
  let repl = ""
  do {
    repl = "0123456789abcdef".charAt(randInt(16))
  } while (repl === shaHex.charAt(index))
  const sha2 = shaHex.slice(0, index) + repl + shaHex.slice(index + 1)
  return a + sha2.slice(0, 32) + ctHex + b + sha2.slice(32)
}

// —— 对外接口 ——
// 发送短信验证码：自动完成滑块验证码 → BMW cop/message → 返回 otpID（作为 ticket）
export async function sendLoginSmsCode(phone: string): Promise<string> {
  if (!/^86\d{11}$/.test(phone)) throw new Error("MOBILE_INVALID")
  const verifyId = await createAndVerifyCaptcha(phone)
  const message = await bmwLoginRequest("/eadrax-coas/v1/cop/message", {
    method: "POST",
    body: JSON.stringify({ mobile: phone, deviceId: randomDeviceId(), verifyId }),
  })
  const data = requireSuccessData<{ otpID?: unknown }>(message, "SMS_REQUEST")
  if (typeof data.otpID !== "string" || !data.otpID) throw new Error("SMS_CHALLENGE_INVALID")
  return data.otpID
}

// 提交短信验证码：直连 BMW login/sms（带 x-login-nonce）
export async function loginWithSmsCode(mobile: string, ticket: string, code: string): Promise<AuthServiceGrant> {
  if (!/^86\d{11}$/.test(mobile)) throw new Error("MOBILE_INVALID")
  const nonce = computeLoginNonce(mobile)
  const value = await bmwLoginRequest("/eadrax-coas/v3/login/sms", {
    method: "POST",
    headers: { "x-login-nonce": nonce },
    body: JSON.stringify({ mobile, otpId: ticket, otpMsg: code }),
  })
  const data = requireSuccessData<RawTokenData>(value, "LOGIN")
  if (typeof data.access_token !== "string" ||
      typeof data.refresh_token !== "string" ||
      typeof data.gcid !== "string") {
    throw new Error("LOGIN_TOKEN_CONTRACT_INVALID")
  }
  const rawExpires = data.expires_in
  const expiresInSeconds = typeof rawExpires === "number" && Number.isFinite(rawExpires)
    ? rawExpires
    : undefined
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    gcid: data.gcid,
    expiresInSeconds,
  }
}

// 用 refresh_token 换新 token（x-login-nonce 的 source 是 gcid；返回的 refresh_token 会轮换）
export async function refreshAccessToken(refreshToken: string, gcid: string): Promise<AuthServiceTokens> {
  const nonce = computeLoginNonce(gcid)
  const value = await bmwLoginRequest("/eadrax-coas/v3/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-login-nonce": nonce },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
  })
  const root = value as RawTokenData & { data?: RawTokenData }
  const data = root.data && typeof root.data === "object" ? root.data : root
  if (typeof data.access_token !== "string") {
    throw new Error("AUTH_REFRESH_REJECTED")
  }
  const rawExpires = data.expires_in
  const expiresInSeconds = typeof rawExpires === "number" && Number.isFinite(rawExpires)
    ? rawExpires
    : undefined
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
    expiresInSeconds,
  }
}

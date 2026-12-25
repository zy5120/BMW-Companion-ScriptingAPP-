// 自定义素材（车辆图 / 组件壁纸）
// 统一存放在 App Group 目录：主 App 与桌面组件都能读取，退出登录/清理缓存不会丢。
// 命名带脚本命名空间，同一设备安装多个本脚本时互不覆盖。
import { prepareThumbnail, removeThumbnail } from "./widget-thumbnails"
import type { Crop } from "./crop-geometry"
import { loadSettings, saveSettings, scriptKeyNamespace } from "./storage"

// 编辑用车辆源图的最长边
const CAR_MAX_EDGE = 1600
// 壁纸源图最长边（裁切前保留一份，方便之后重新裁切）
const WALLPAPER_MAX_EDGE = 2000
// 壁纸保存的 JPEG 质量
const WALLPAPER_QUALITY = 0.85
// 裁切后的输出尺寸：小号是正方形，中/大号是宽幅（两者显示区域一致）
const WALLPAPER_SMALL_SIZE = { width: 640, height: 640 }
const WALLPAPER_WIDE_SIZE = { width: 1280, height: 598 }

export type WallpaperVariant = "small" | "wide"

export function customCarImagePath(vin?: string): string {
  const suffix = vin && vin.trim() ? `-${vin.trim().toUpperCase()}` : ""
  return `${FileManager.appGroupDocumentsDirectory}/custom-car-${scriptKeyNamespace()}${suffix}.png`
}

export function customWallpaperPath(): string {
  return `${FileManager.appGroupDocumentsDirectory}/custom-wallpaper-${scriptKeyNamespace()}.jpg`
}

// 裁切源图（保留原图，方便重新裁切）
export function wallpaperSourcePath(): string {
  return `${FileManager.appGroupDocumentsDirectory}/custom-wallpaper-source-${scriptKeyNamespace()}.jpg`
}

// 裁切后的成品：small（小号组件）/ wide（中号 + 大号组件）
export function wallpaperVariantPath(variant: WallpaperVariant): string {
  return `${FileManager.appGroupDocumentsDirectory}/custom-wallpaper-${variant === "small" ? "s" : "l"}-${scriptKeyNamespace()}.jpg`
}

// 等比缩放到最长边不超过 maxEdge，并把方向归一化（相册照片可能带 EXIF 旋转）
function normalized(image: UIImage, maxEdge: number): UIImage {
  const longest = Math.max(image.width, image.height)
  if (!Number.isFinite(longest) || longest <= 0) return image
  const ratio = longest > maxEdge ? maxEdge / longest : 1
  const width = Math.max(1, Math.round(image.width * ratio))
  const height = Math.max(1, Math.round(image.height * ratio))
  return image.preparingThumbnail({ width, height }) ?? image
}

type ImageFile = { image: UIImage; path: string; jpeg?: boolean }

function drop(path: string) {
  try { if (FileManager.existsSync(path)) FileManager.removeSync(path) } catch {}
}

// 源图、成品和裁切记录一起提交。写入途中出错时回滚，避免已有车图丢失或两种尺寸不同步。
function commitImages(files: ImageFile[], commitSettings: () => void) {
  const stamp = Date.now() + "-" + Math.random().toString(36).slice(2)
  const items = files.map(file => ({
    ...file, temp: file.path + "." + stamp + (file.jpeg ? ".jpg" : ".png"),
    backup: file.path + "." + stamp + ".old", backedUp: false, installed: false,
  }))
  try {
    for (const { image, temp, jpeg } of items) {
      const data = jpeg ? image.toJPEGData(WALLPAPER_QUALITY) : image.toPNGData()
      if (!data) throw new Error("IMAGE_ENCODE_FAILED")
      FileManager.writeAsDataSync(temp, data)
      if (!UIImage.fromFile(temp)) throw new Error("IMAGE_READBACK_FAILED")
    }
    for (const item of items) {
      if (FileManager.existsSync(item.path)) {
        FileManager.renameSync(item.path, item.backup)
        item.backedUp = true
      }
      FileManager.renameSync(item.temp, item.path)
      item.installed = true
    }
    commitSettings()
  } catch (error) {
    for (const item of items) {
      if (item.installed) drop(item.path)
      if (item.backedUp) {
        try { FileManager.renameSync(item.backup, item.path) } catch {}
      }
    }
    throw error
  } finally {
    for (const item of items) drop(item.temp)
  }
  for (const item of items) if (item.backedUp) drop(item.backup)
}

function readImage(path: string): UIImage | null {
  try { return FileManager.existsSync(path) ? UIImage.fromFile(path) : null } catch { return null }
}

// ---------- 自定义车辆图 ----------

export function activeCarPath(vin?: string): string | null {
  try {
    const key = vin?.trim().toUpperCase()
    const settings = loadSettings()
    if (key) {
      if (settings.customCarImageEnabledByVin?.[key] === false) return null
      const path = customCarImagePath(key)
      if (FileManager.existsSync(path)) return path
    }
    // 旧版仅有本地文件，无更新时间。明确恢复默认后，演示模式也要忽略旧图。
    if (settings.customCarImageEnabled === false && settings.customCarImageUpdatedAt) return null
    if (key && settings.customCarCrops?.demo) return null
    const legacy = customCarImagePath()
    if (FileManager.existsSync(legacy)) return legacy
  } catch {}
  return null
}

export function hasCustomCarImage(vin?: string): boolean {
  return !!activeCarPath(vin)
}

export function loadCustomCarImage(vin?: string): UIImage | null {
  try {
    const path = activeCarPath(vin)
    return path ? UIImage.fromFile(path) : null
  } catch {
    return null
  }
}

// 下载和选择相册都只返回草稿，用户确认前不写入共享目录。
export async function downloadCustomCarImage(url: string): Promise<UIImage> {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) throw new Error("URL_INVALID")
  let image: UIImage | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    image = await Promise.race([
      UIImage.fromURL(trimmed),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 15000) }),
    ])
  } catch {
    image = null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  if (!image) throw new Error("IMAGE_DOWNLOAD_FAILED")
  return normalized(image, CAR_MAX_EDGE)
}

export async function pickCarImageFromLibrary(): Promise<UIImage | null> {
  const picked = await Photos.pickPhotos(1)
  return picked?.[0] ? normalized(picked[0], CAR_MAX_EDGE) : null
}

export type VehicleAsset = "car" | "logo"

export function assetPath(kind: VehicleAsset, vin?: string) {
  const path = customCarImagePath(vin)
  return kind === "logo" ? path.replace("/custom-car-", "/custom-logo-") : path
}

function sourcePath(kind: VehicleAsset, vin?: string) {
  return assetPath(kind, vin).replace(/\.png$/, "-source.png")
}

export function loadVehicleSource(kind: VehicleAsset, vin?: string): UIImage | null {
  return readImage(sourcePath(kind, vin))
}

export function loadCustomLogo(vin?: string): UIImage | null {
  try { return readImage(assetPath("logo", vin)) } catch { return null }
}

export function saveCarPreference(vin: string | undefined, url: string, crop?: Crop) {
  const s = { ...loadSettings() }
  const key = vin?.trim().toUpperCase()
  const updatedAt = new Date().toISOString()
  if (crop) s.customCarCrops = { ...s.customCarCrops, [key || "demo"]: crop }
  if (key) {
    s.customCarImageUrlByVin = { ...s.customCarImageUrlByVin, [key]: url }
    s.customCarImageEnabledByVin = { ...s.customCarImageEnabledByVin, [key]: !!crop }
    s.customCarImageUpdatedAtByVin = { ...s.customCarImageUpdatedAtByVin, [key]: updatedAt }
  } else {
    s.customCarImageUrl = url
    s.customCarImageEnabled = !!crop
    s.customCarImageUpdatedAt = updatedAt
  }
  saveSettings(s, true)
}

export function saveVehicleCrop(kind: VehicleAsset, vin: string | undefined, source: UIImage,
  image: UIImage, crop: Crop, url = "", reusingSource = false): UIImage {
  // 保留 App 预览成品和裁切源图，组件另存小图。
  const output = normalized(image, kind === "logo" ? 192 : 960)
  const files = [{ path: assetPath(kind, vin), image: output }]
  if (!reusingSource) files.push({ path: sourcePath(kind, vin), image: source })
  commitImages(files, () => {
    if (kind === "car") return saveCarPreference(vin, url, crop)
    const s = loadSettings()
    const key = vin?.trim().toUpperCase() || "demo"
    saveSettings({ ...s, customLogoCrops: { ...s.customLogoCrops, [key]: crop } }, true)
  })
  prepareThumbnail(files[0].path, kind, output)
  return output
}

export function restoreBrandLogo(vin?: string) {
  const path = assetPath("logo", vin)
  if (exists(path)) FileManager.removeSync(path)
  removeThumbnail(path, "logo")
  drop(sourcePath("logo", vin))
}

// ---------- 组件壁纸 ----------

function exists(path: string): boolean {
  try {
    return FileManager.existsSync(path)
  } catch {
    return false
  }
}

export function hasCustomWallpaper(): boolean {
  return exists(wallpaperVariantPath("small")) || exists(wallpaperVariantPath("wide")) || exists(customWallpaperPath())
}

// 读取指定尺寸的壁纸；没裁切过的尺寸会用另一份或旧版整图兑底
export function wallpaperPaths(variant: WallpaperVariant): string[] {
  return variant === "small"
    ? [wallpaperVariantPath("small"), wallpaperVariantPath("wide"), customWallpaperPath()]
    : [wallpaperVariantPath("wide"), customWallpaperPath(), wallpaperVariantPath("small")]
}

export function loadCustomWallpaper(variant: WallpaperVariant = "wide"): UIImage | null {
  for (const path of wallpaperPaths(variant)) {
    const image = readImage(path)
    if (image) return image
  }
  return null
}

// 上次选的那张原图（用于「重新裁切」）
export function hasWallpaperSource(): boolean {
  return exists(wallpaperSourcePath())
}

export function loadWallpaperSource(): UIImage | null {
  if (!exists(wallpaperSourcePath())) return null
  try {
    return UIImage.fromFile(wallpaperSourcePath())
  } catch {
    return null
  }
}

// 从系统相册选一张图片（只读取用户主动选择的那张，不需要整库权限），归一化后返回（不落盘）
export async function pickWallpaperSource(): Promise<UIImage | null> {
  const picked = await Photos.pickPhotos(1)
  const source = picked && picked.length > 0 ? picked[0] : null
  if (!source) return null
  return normalized(source, WALLPAPER_MAX_EDGE)
}

// 保存裁切源图 + 两个尺寸的成品
export function saveWallpaperCrops(source: UIImage, small: UIImage, wide: UIImage,
  crops: { small: Crop; wide: Crop }, dim: number, reusingSource = false): void {
  const files: ImageFile[] = [
    { path: wallpaperVariantPath("small"), image: small.preparingThumbnail(WALLPAPER_SMALL_SIZE) ?? small, jpeg: true },
    { path: wallpaperVariantPath("wide"), image: wide.preparingThumbnail(WALLPAPER_WIDE_SIZE) ?? wide, jpeg: true },
  ]
  if (!reusingSource) files.push({ path: wallpaperSourcePath(), image: source, jpeg: true })
  commitImages(files, () => saveSettings({
    ...loadSettings(), wallpaperKind: "photo", wallpaperCrops: crops, wallpaperDim: dim,
  }, true))
  prepareThumbnail(files[0].path, "small", files[0].image)
  prepareThumbnail(files[1].path, "wide", files[1].image)
}

export function removeCustomWallpaper(): void {
  for (const path of [wallpaperSourcePath(), wallpaperVariantPath("small"), wallpaperVariantPath("wide"), customWallpaperPath()]) {
    removeThumbnail(path, "small")
    removeThumbnail(path, "wide")
    try {
      if (exists(path)) FileManager.removeSync(path)
    } catch {}
  }
}

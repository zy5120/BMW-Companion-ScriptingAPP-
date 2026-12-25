// 只有 App 生成本地成品。组件不用下载车图，也不读取相册或裁切源文件。
import { Script } from "scripting"
import type { ImageQuality } from "./domain"
import { widgetImageQuality } from "./storage"
import { indexedCarPNG } from "./car-png"

const sizes = {
  compact: {
    car: { width: 238, height: 128, bytes: 6900 },
    logo: { width: 44, height: 44, bytes: 1460 },
    small: { width: 210, height: 210, bytes: 7400 },
    wide: { width: 340, height: 160, bytes: 7400 },
  },
  clear: {
    car: { width: 320, height: 180, bytes: 14000 },
    logo: { width: 66, height: 66, bytes: 6200 },
    small: { width: 272, height: 272, bytes: 14000 },
    wide: { width: 476, height: 224, bytes: 15000 },
  },
  original: {
    car: { width: 1024, height: 640, bytes: 1536 * 1024 },
    logo: { width: 192, height: 192, bytes: 192 * 1024 },
    small: { width: 640, height: 640, bytes: 768 * 1024 },
    wide: { width: 1280, height: 600, bytes: 1024 * 1024 },
  },
}
type Kind = keyof typeof sizes.compact
type Box = { width: number; height: number }
type Profile = ImageQuality | "v2"
const bounds = (kind: Kind, profile: Profile) => sizes[profile === "v2" ? "compact" : profile][kind]

function target(source: string, kind: Kind, profile: Profile) {
  const { width, height } = bounds(kind, profile)
  return source + (profile === "v2" ? ".widget-v2-" : ".widget-v3-") + kind + "-" + width + "x" + height +
    (kind === "car" || kind === "logo" ? ".png" : ".jpg")
}

function stamp(path: string, maxBytes = Infinity, stat = FileManager.statSync(path)): string {
  if (!Number.isFinite(stat.size) || !(stat.size > 0 && stat.size <= maxBytes) ||
      !Number.isFinite(stat.modificationDate)) throw new Error("INVALID_FILE")
  return stat.size + "/" + stat.modificationDate
}

function remove(path: string) {
  try { if (FileManager.existsSync(path)) FileManager.removeSync(path) } catch {}
}
function legacy(source: string, kind: Kind) {
  const suffix = { car: "384x208.png", logo: "66x66.png", small: "288x288.jpg", wide: "510x240.jpg" }
  return source + ".widget-v1-" + kind + "-" + suffix[kind]
}
function dropPair(path: string) {
  remove(path + ".info")
  remove(path)
}
export function removeThumbnail(source: string, kind: Kind) {
  for (const tier of ["original","clear","compact","v2"] as const) dropPair(target(source, kind, tier))
  dropPair(legacy(source, kind))
}

type ThumbnailCheck =
  | { state: "ok"; path: string; bytes: number; profile: Profile }
  | { state: "missing" | "default" | "stale" | "oversize" | "read" | "signature" | "changed" }

function check(source: string, kind: Kind, profile: Profile): ThumbnailCheck {
  const path = target(source, kind, profile)
  if (!FileManager.existsSync(path)) return { state: "stale" }
  const stat = FileManager.statSync(path)
  const max = bounds(kind, profile).bytes
  if (stat.size > max) return { state: "oversize" }
  if (!FileManager.existsSync(path + ".info")) return { state: "signature" }
  const expected = stamp(source) + ":" + stamp(path, max, stat)
  if (FileManager.readAsStringSync(path + ".info", "utf8") !== expected) return { state: "changed" }
  return { state: "ok", path, bytes: stat.size, profile }
}

// 升级、切换清晰度的间隙可用同一份源文件生成的较小成品过渡，轻量档绝不加载大图。
export function inspectThumbnail(source: string | null | undefined, kind: Kind, quality = widgetImageQuality()): ThumbnailCheck {
  try {
    if (!source || !FileManager.existsSync(source)) return { state: kind === "logo" ? "default" : "missing" }
    const item = check(source, kind, quality)
    if (item.state === "ok") return item
    for (const alt of ["clear", "compact", "v2"] as const) {
      if (alt === quality || (alt === "clear" && quality !== "original")) continue
      const other = check(source, kind, alt)
      if (other.state === "ok") return other
    }
    return item
  } catch { return { state: "read" } }
}

export function thumbnailPath(source: string, kind: Kind, quality = widgetImageQuality()): string | null {
  const result = inspectThumbnail(source, kind, quality)
  return result.state === "ok" ? result.path : null
}

export function fitsThumbnail(image: UIImage, kind: Kind, profile: Profile = widgetImageQuality()): boolean {
  return fits(image, bounds(kind, profile))
}

function fits(image: UIImage | null, box: Box): boolean {
  if (!image) return false
  const scale = Math.max(1, image.scale ?? 1)
  return image.width > 0 && image.height > 0 &&
    Math.round(image.width * scale) <= box.width && Math.round(image.height * scale) <= box.height
}

// 仅用于 0.6.26 直接升级、App 尚未运行的情况。旧版已验证过像素，仍需核对双签名。
// 最多临时读取一张 384×208 旧缩略图，绝不在组件里读取高清来源。
export function legacyCar(source: string) {
  try {
    const path = legacy(source, "car")
    if (!FileManager.existsSync(path + ".info") || !FileManager.existsSync(path)) return
    const stampPair = stamp(source) + ":" + stamp(path, 336 * 1024)
    if (FileManager.readAsStringSync(path + ".info", "utf8") !== stampPair) return
    const old = UIImage.fromFile(path)
    if (!old || !fits(old, {width: 384, height: 208})) return
    for (const width of [110, 88, 64, 46]) {
      const data = old.preparingThumbnail({ width, height: 64 })?.toPNGData()
      if (!data || !(data.size > 0 && data.size <= sizes.compact.car.bytes)) continue
      const image = UIImage.fromData(data, 1)
      if (image && fits(image, sizes.compact.car)) return { image, bytes: data.size }
    }
  } catch {}
}

// 原生缩略图可能带有屏幕倍率、取整误差，或对内存中的裁切成品返回 null。
// 根据编码后的真实像素调整目标尺寸，改用等比绘制时仍从同一张源图采样。
function resize(original: UIImage, box: Box): UIImage | null {
  if (fits(original, box)) return original
  let small: UIImage | null = null
  try { small = original.preparingThumbnail(box) } catch {}
  if (small && small !== original && small.width > 0 && small.height > 0 &&
      small.width <= box.width * 3 + 1 && small.height <= box.height * 3 + 1) return small
  try {
    const ratio = Math.min(box.width / original.width, box.height / original.height, 1)
    return original.renderedIn({width: Math.max(1, Math.round(original.width * ratio)),
      height: Math.max(1, Math.round(original.height * ratio))})
  } catch { return null }
}

function encodeThumbnail(original: UIImage, kind: Kind, quality: ImageQuality): Data | null {
  const limit = sizes[quality][kind]
  let box: Box = { width: limit.width, height: limit.height }
  const png = kind === "car" || kind === "logo"
  for (let round = 0; round < 6; round++) {
    const small = resize(original, box)
    if (!small || !(small.width > 0 && small.height > 0)) return null
    let ratio = 1
    for (const q of png ? [1] : quality === "compact" ? [0.82, 0.64, 0.48] : [0.92, 0.82, 0.70]) {
      let data = png ? small.toPNGData() : small.toJPEGData(q)
      if (!data || (data.size != null && (!Number.isFinite(data.size) || data.size <= 0))) return null
      // 以 scale=1 回读，避免把像素尺寸再次乘以设备倍率。
      const physical = (small.scale ?? 1) !== 1 || !fits(small, limit) ? UIImage.fromData(data, 1) : small
      if (!physical) return null
      if (!fits(physical, limit)) {
        const scale = Math.max(1, physical.scale ?? 1)
        ratio = Math.min(limit.width / (physical.width * scale), limit.height / (physical.height * scale))
        break
      }
      if (kind === "car" && quality !== "original" && data.size > limit.bytes) {
        const indexed = indexedCarPNG(data)
        if (indexed && indexed.size < data.size) {
          try { if (indexed.size > limit.bytes || UIImage.fromData(indexed, 1)) data = indexed } catch {}
        }
      }
      if (data.size == null || data.size <= limit.bytes) return data
      ratio = Math.sqrt(limit.bytes / data.size) * 0.96
    }
    box = { width: Math.max(1, Math.floor(box.width * Math.min(0.96, ratio))),
      height: Math.max(1, Math.floor(box.height * Math.min(0.96, ratio))) }
  }
  return null
}

export function prepareThumbnail(source: string, kind: Kind, updated?: UIImage, quality = widgetImageQuality(), verify = false): boolean {
  if (Script.env !== "index") return false
  const path = target(source, kind, quality)
  const tmp = path + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + path.slice(-4)
  try {
    if (!FileManager.existsSync(source)) return false
    if (!updated && check(source, kind, quality).state === "ok") {
      if (!verify) return false
      try { if (fits(UIImage.fromFile(path), sizes[quality][kind])) return false } catch {}
    }
    const input = stamp(source)
    const original = updated ?? UIImage.fromFile(source)
    if (!original) return false
    const limit = sizes[quality][kind]
    // 原画优先复制经过校验的官方图或裁切成品，避免重复编码和 JPEG 损失。
    const copy = quality === "original" && fits(original, limit) && FileManager.statSync(source).size <= limit.bytes
    let data: Data | null = null
    if (copy) {
      try { data = FileManager.readAsDataSync(source) } catch {}
    }
    if (!data) data = encodeThumbnail(original, kind, quality)
    if (!data) return false
    FileManager.writeAsDataSync(tmp, data)
    const size = FileManager.statSync(tmp).size
    if (!(size > 0 && size <= limit.bytes) || (data.size != null && size !== data.size)) return false
    if (!fits(UIImage.fromFile(tmp), limit) || stamp(source) !== input) return false
    // 新图校验完成前不移除任何旧成品。文件签名使用实际落盘后的属性。
    remove(path)
    FileManager.renameSync(tmp, path)
    FileManager.writeAsStringSync(path + ".info", input + ":" + stamp(path, limit.bytes), "utf8")
    if (check(source, kind, quality).state !== "ok") return false
    dropPair(legacy(source, kind))
    dropPair(target(source, kind, "v2"))
    return true
  } catch { return false } finally { remove(tmp) }
}

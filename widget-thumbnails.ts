// App 独立生成组件专用文件。组件只核对文件属性和签名，不解码原图或裁切源图。
import { Script } from "scripting"

// 压缩文件大小和解码像素分别限制。自定义背景与节日背景互斥。
const limits = {
  car: { width: 238, height: 128, bytes: 6900 },
  logo: { width: 44, height: 44, bytes: 1460 },
  small: { width: 210, height: 210, bytes: 7400 },
  wide: { width: 340, height: 160, bytes: 7400 },
}
type Kind = keyof typeof limits

function target(source: string, kind: Kind) {
  const { width, height } = limits[kind]
  return source + ".widget-v2-" + kind + "-" + width + "x" + height +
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

function removeV1(source: string, kind: Kind) {
  const suffix = { car: "384x208.png", logo: "66x66.png", small: "288x288.jpg", wide: "510x240.jpg" }
  const path = source + ".widget-v1-" + kind + "-" + suffix[kind]
  remove(path + ".info")
  remove(path)
}

export function removeThumbnail(source: string, kind: Kind) {
  const path = target(source, kind)
  remove(path + ".info")
  remove(path)
  removeV1(source, kind)
}

// 只检查文件属性与签名。原图存在却缺少合规缓存时，提示回 App 重新生成小图。
type ThumbnailCheck =
  | { state: "ok"; path: string; bytes: number }
  | { state: "missing" | "default" | "stale" | "oversize" | "read" }

export function inspectThumbnail(source: string | null | undefined, kind: Kind): ThumbnailCheck {
  try {
    if (!source || !FileManager.existsSync(source)) return { state: kind === "logo" ? "default" : "missing" }
    const path = target(source, kind)
    if (!FileManager.existsSync(path)) return { state: "stale" }
    const stat = FileManager.statSync(path)
    if (stat.size > limits[kind].bytes) return { state: "oversize" }
    if (!FileManager.existsSync(path + ".info")) return { state: "stale" }
    const expected = stamp(source) + ":" + stamp(path, limits[kind].bytes, stat)
    if (FileManager.readAsStringSync(path + ".info", "utf8") !== expected) return { state: "stale" }
    return { state: "ok", path, bytes: stat.size }
  } catch { return { state: "read" } }
}

export function thumbnailPath(source: string, kind: Kind): string | null {
  const result = inspectThumbnail(source, kind)
  return result.state === "ok" ? result.path : null
}

export function fitsThumbnail(image: UIImage, kind: Kind): boolean {
  return fits(image, limits[kind])
}

function fits(image: UIImage | null, box: { width: number; height: number }): boolean {
  if (!image) return false
  const scale = Math.max(1, image.scale ?? 1)
  return image.width > 0 && image.height > 0 &&
    image.width * scale <= box.width && image.height * scale <= box.height
}

// 透明车图与车标始终使用 PNG。背景先降低 JPEG 质量，仍超限时再按面积缩小。
// 每轮从原图采样，避免反复编码损失。任何失败都不允许以原图作为组件的替代图。
function encodeThumbnail(original: UIImage, kind: Kind, tmp: string): boolean {
  const limit = limits[kind]
  let box = { width: limit.width, height: limit.height }
  const png = kind === "car" || kind === "logo"
  for (let round = 0; round < 6; round++) {
    const small = fits(original, box) ? original : original.preparingThumbnail(box)
    if (!small || !fits(small, box)) return false
    let measured = 0
    for (const quality of png ? [1] : [0.82, 0.64, 0.48]) {
      const data = png ? small.toPNGData() : small.toJPEGData(quality)
      if (!data) return false
      if (data.size != null && (!Number.isFinite(data.size) || data.size <= 0)) return false
      measured = data.size
      if (measured > limit.bytes) continue
      FileManager.writeAsDataSync(tmp, data)
      measured = FileManager.statSync(tmp).size
      if (!Number.isFinite(measured) || measured <= 0) return false
      if (measured <= limit.bytes) return data.size == null || measured === data.size
      remove(tmp)
    }
    const ratio = Math.min(0.90, Math.sqrt(limit.bytes / measured) * 0.95)
    const scale = Math.max(1, small.scale ?? 1)
    box = {
      width: Math.max(1, Math.floor(small.width * scale * ratio)),
      height: Math.max(1, Math.floor(small.height * scale * ratio)),
    }
  }
  return false
}

// 源文件未变时直接复用。缩放失败只跳过这一张。
export function prepareThumbnail(source: string, kind: Kind, updated?: UIImage): boolean {
  if (Script.env !== "index") return false
  const path = target(source, kind)
  const tmp = path + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + path.slice(-4)
  try {
    if (!FileManager.existsSync(source) || (!updated && thumbnailPath(source, kind))) return false
    const input = stamp(source)
    remove(path + ".info")
    const original = updated ?? UIImage.fromFile(source)
    if (!original || !encodeThumbnail(original, kind, tmp)) return false
    if (!fits(UIImage.fromFile(tmp), limits[kind]) || stamp(source) !== input) return false
    remove(path)
    FileManager.renameSync(tmp, path)
    FileManager.writeAsStringSync(path + ".info", input + ":" + stamp(path, limits[kind].bytes), "utf8")
    removeV1(source, kind)
    return true
  } catch { return false } finally { remove(tmp) }
}

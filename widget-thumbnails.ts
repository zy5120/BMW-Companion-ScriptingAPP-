// App 独立生成组件专用文件。组件只核对文件属性和签名，不解码原图或裁切源图。
import { Script } from "scripting"

const limits = {
  car: { width: 384, height: 208 },
  logo: { width: 66, height: 66 },
  small: { width: 288, height: 288 },
  wide: { width: 510, height: 240 },
}
type Kind = keyof typeof limits

function target(source: string, kind: Kind) {
  const { width, height } = limits[kind]
  return source + ".widget-v1-" + kind + "-" + width + "x" + height +
    (kind === "car" || kind === "logo" ? ".png" : ".jpg")
}

function stamp(path: string): string {
  const stat = FileManager.statSync(path)
  if (!(stat.size > 0) || !Number.isFinite(stat.modificationDate)) throw new Error("INVALID_FILE")
  return stat.size + "/" + stat.modificationDate
}

function remove(path: string) {
  try { if (FileManager.existsSync(path)) FileManager.removeSync(path) } catch {}
}

export function removeThumbnail(source: string, kind: Kind) {
  const path = target(source, kind)
  remove(path + ".info")
  remove(path)
}

// 文件被替换、删掉或写入中断时拒绝使用旧图。仅 App 验证像素尺寸后才会写入对应记录。
export function thumbnailPath(source: string, kind: Kind): string | null {
  const path = target(source, kind)
  try {
    if (!FileManager.existsSync(path) || !FileManager.existsSync(source) || !FileManager.existsSync(path + ".info")) return null
    const expected = stamp(source) + ":" + stamp(path)
    return FileManager.readAsStringSync(path + ".info", "utf8") === expected ? path : null
  } catch { return null }
}

function fits(image: UIImage | null, kind: Kind): boolean {
  if (!image) return false
  const scale = Math.max(1, image.scale ?? 1)
  return image.width > 0 && image.height > 0 &&
    image.width * scale <= limits[kind].width && image.height * scale <= limits[kind].height
}

// 返回是否生成了新图。源文件未变时直接复用，不反复压缩 JPEG。
// 缩放失败只跳过这一张，绝不把超尺寸输入写进组件缓存。
export function prepareThumbnail(source: string, kind: Kind, updated?: UIImage): boolean {
  if (Script.env !== "index") return false
  const path = target(source, kind)
  const tmp = path + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + path.slice(-4)
  try {
    if (!FileManager.existsSync(source) || (!updated && thumbnailPath(source, kind))) return false
    const input = stamp(source)
    remove(path + ".info")
    const original = updated ?? UIImage.fromFile(source)
    if (!original) return false
    const small = fits(original, kind) ? original : original.preparingThumbnail(limits[kind])
    if (!small || !fits(small, kind)) return false
    const bytes = kind === "car" || kind === "logo" ? small.toPNGData() : small.toJPEGData(0.82)
    if (!bytes) return false
    FileManager.writeAsDataSync(tmp, bytes)
    if (!fits(UIImage.fromFile(tmp), kind) || stamp(source) !== input) return false
    remove(path)
    FileManager.renameSync(tmp, path)
    FileManager.writeAsStringSync(path + ".info", input + ":" + stamp(path), "utf8")
    return true
  } catch { return false } finally { remove(tmp) }
}

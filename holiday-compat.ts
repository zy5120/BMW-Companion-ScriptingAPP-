import type { ImageQuality } from "./domain"
// iOS 17 桌面只使用打包好的小图。没有数据或素材损坏时保留数字和原生底色。
import { Script, type DynamicImageSource } from "scripting"
import type { HolidayId } from "./holiday-calendar"
import type { WidgetAppearance } from "./domain"
import type { ImageProbe } from "./widget-diagnostics"
import { holidayWallpaperPath } from "./holiday-art"
import { letteringPath } from "./holiday-lettering"

export type HolidayImage = UIImage | DynamicImageSource<UIImage>
export type HolidayRenderer = "standard" | "prepared" | "simple"

export function holidayRenderer(simple?: boolean): HolidayRenderer {
  if (simple) return "simple"
  const major = Number.parseInt(Device.systemVersion, 10)
  return major > 0 && major <= 17 ? "prepared" : "standard"
}

type Source = { path: string } | { png: string }

// 只统计本次实际使用的图片，不为诊断重新读文件或解码。统计失败时仍照常显示。
function variants(
  appearance: WidgetAppearance,
  part: "background" | "letters" | "meter",
  probe: ImageProbe | undefined,
  source: (light: boolean) => Source | null,
): HolidayImage | null {
  let state: Parameters<ImageProbe>[1] = "read"
  let bytes: number | undefined
  let sample: UIImage | undefined
  const read = (light: boolean) => {
    state = "read"
    sample = undefined
    const input = source(light)
    if (!input) {
      state = "missing"
      return null
    }
    if (probe) {
      try {
        // Base64 只含当前档的 PNG，不把同组其他档位的 JSON 算进压缩图大小。
        const size = "path" in input ? FileManager.statSync(input.path).size
          : Math.floor(input.png.length * 3 / 4) - (input.png.endsWith("==") ? 2 : input.png.endsWith("=") ? 1 : 0)
        if (Number.isFinite(size)) bytes = (bytes ?? 0) + size
      } catch {}
    }
    state = "decode"
    const image = "path" in input ? UIImage.fromFile(input.path)
      : input.png.startsWith("iVBOR") ? UIImage.fromBase64String(input.png) : null
    if (!image) return null
    state = "ok"
    sample = image
    return image
  }
  try {
    if (appearance !== "system") return read(appearance === "light")
    const light = read(true)
    if (!light) return null
    const dark = read(false)
    return dark ? { light, dark } : null
  } catch { return null }
  finally {
    try { probe?.(part, state, bytes, sample) } catch {}
  }
}

export function preparedBackground(id: HolidayId, small: boolean, appearance: WidgetAppearance, probe?: ImageProbe, quality: ImageQuality = "compact") {
  return variants(appearance, "background", probe, light => {
    const path = holidayWallpaperPath(id, small, light, quality)
    return path ? { path } : null
  })
}

export function preparedLettering(id: HolidayId, appearance: WidgetAppearance, probe?: ImageProbe, original = false) {
  return variants(appearance, "letters", probe, light => {
    const path = letteringPath(id, light, original)
    return path ? { path } : null
  })
}

// 每次按主题和深浅只读取对应的小分组，只解码正在显示的那一格。
// 档位沿用 meterSVG 规则。月相按 1% 变化，不能简化成普通的十格。
export function preparedMeter(id: HolidayId, percent: number, appearance: WidgetAppearance, probe?: ImageProbe) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return null
  const name = id === "xmas" ? "christmas" : id === "reunion" ? "spring" : id
  const group = id === "moon" ? "-" + Math.floor(percent / 10) : ""
  const index = id === "moon" ? percent % 10 : percent === 0 ? 0 : percent === 100 ? 10 :
    Math.min(9, Math.max(1, Math.round(percent / 10)))
  return variants(appearance, "meter", probe, light => {
    const path = `${Script.directory}/meter-art/${name}-${light ? "light" : "dark"}${group}.json`
    let raw: string
    try { raw = FileManager.readAsStringSync(path) } catch (error) {
      if (probe && !FileManager.existsSync(path)) return null
      throw error
    }
    const value = JSON.parse(raw)?.[index]
    return typeof value === "string" ? { png: value } : null
  })
}

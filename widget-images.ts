import { widgetImageQuality } from "./storage"
import { Script } from "scripting"
import { activeCarPath, assetPath, wallpaperPaths, type WallpaperVariant } from "./assets"
import { carImageCachePath } from "./official-image"
import { fitsThumbnail, inspectThumbnail, legacyCar, prepareThumbnail } from "./widget-thumbnails"
import type { ImageProbe } from "./widget-diagnostics"

function carSource(vin?: string): string | null {
  return activeCarPath(vin) ?? (vin ? carImageCachePath(vin) : null)
}

// 探针只接收结果和已加载小图，诊断异常不影响正常显示。
function report(probe: ImageProbe | undefined, ...args: Parameters<ImageProbe>) {
  try { probe?.(...args) } catch {}
}

function readThumbnail(kind: "car" | "logo", vin?: string, probe?: ImageProbe, quality = widgetImageQuality()): UIImage | null {
  try {
    const source = kind === "car" ? carSource(vin) : assetPath("logo", vin)
    const result = inspectThumbnail(source, kind, quality)
    if (result.state !== "ok") {
      if (source && kind === "car") {
        const previous = legacyCar(source)
        if (previous) {
          report(probe, kind, "ok", previous.bytes, previous.image, "legacy")
          return previous.image
        }
      }
      report(probe, kind, result.state)
      return null
    }
    const image = UIImage.fromFile(result.path)
    if (!image || !fitsThumbnail(image, kind, result.profile)) {
      report(probe, kind, image ? "oversize" : "decode")
      return null
    }
    report(probe, kind, "ok", result.bytes, image, result.profile === quality ? undefined : "legacy")
    return image
  } catch {
    report(probe, kind, "read")
    return null
  }
}

export function loadWidgetCar(vin?: string, probe?: ImageProbe, quality = widgetImageQuality()): UIImage | null {
  return readThumbnail("car", vin, probe, quality)
}

export function loadWidgetLogo(vin?: string, probe?: ImageProbe, quality = widgetImageQuality()): UIImage | null {
  return readThumbnail("logo", vin, probe, quality)
}

function backgroundSource(variant: WallpaperVariant): string | undefined {
  return wallpaperPaths(variant).find(path => FileManager.existsSync(path))
}

export function widgetWallpaperPath(variant: WallpaperVariant, probe?: ImageProbe, quality = widgetImageQuality()): string | null {
  try {
    const result = inspectThumbnail(backgroundSource(variant), variant, quality)
    if (result.state !== "ok") {
      report(probe, "background", result.state)
      return null
    }
    // 壁纸由原生视图读取，不能为了记录尺寸再解码一次。
    report(probe, "background", "ok", result.bytes, undefined, result.profile === quality ? undefined : "legacy")
    return result.path
  } catch {
    report(probe, "background", "read")
    return null
  }
}

// 升级、切车、登录时按需补图。逐张处理，不同时打开两种尺寸的背景。
// 包内节日图已经缩小，无需再生成 14 套图片。
export function prepareWidgetImages(vin?: string, verify = false, quality = widgetImageQuality()): boolean {
  if (Script.env !== "index") return false
  let changed = false
  try {
    const car = carSource(vin)
    if (car && prepareThumbnail(car, "car", undefined, quality, verify)) changed = true
  } catch {}
  try {
    if (prepareThumbnail(assetPath("logo", vin), "logo", undefined, quality, verify)) changed = true
  } catch {}
  for (const size of ["small", "wide"] as const) {
    try {
      const source = backgroundSource(size)
      if (source && prepareThumbnail(source, size, undefined, quality, verify)) changed = true
    } catch {}
  }
  return changed
}

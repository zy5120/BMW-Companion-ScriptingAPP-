import { Script } from "scripting"
import { activeCarPath, assetPath, wallpaperPaths, type WallpaperVariant } from "./assets"
import { carImageCachePath } from "./official-image"
import { prepareThumbnail, thumbnailPath } from "./widget-thumbnails"

function carSource(vin?: string): string | null {
  return activeCarPath(vin) ?? (vin ? carImageCachePath(vin) : null)
}

export function loadWidgetCar(vin?: string): UIImage | null {
  try {
    const source = carSource(vin)
    const path = source && thumbnailPath(source, "car")
    return path ? UIImage.fromFile(path) : null
  } catch { return null }
}

export function loadWidgetLogo(vin?: string): UIImage | null {
  try {
    const path = thumbnailPath(assetPath("logo", vin), "logo")
    return path ? UIImage.fromFile(path) : null
  } catch { return null }
}

function backgroundSource(variant: WallpaperVariant): string | undefined {
  return wallpaperPaths(variant).find(path => FileManager.existsSync(path))
}

export function widgetWallpaperPath(variant: WallpaperVariant): string | null {
  try {
    const source = backgroundSource(variant)
    return source ? thumbnailPath(source, variant) : null
  } catch { return null }
}

// 升级、切车、登录时按需补图。逐张处理，不同时打开两种尺寸的背景。
// 包内节日图已经缩小，无需再生成 14 套图片。
export function prepareWidgetImages(vin?: string): boolean {
  if (Script.env !== "index") return false
  let changed = false
  try {
    const car = carSource(vin)
    if (car && prepareThumbnail(car, "car")) changed = true
  } catch {}
  try {
    if (prepareThumbnail(assetPath("logo", vin), "logo")) changed = true
  } catch {}
  for (const size of ["small", "wide"] as const) {
    try {
      const source = backgroundSource(size)
      if (source && prepareThumbnail(source, size)) changed = true
    } catch {}
  }
  return changed
}

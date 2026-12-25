// 平移量是画框宽高的比例，缩放相对于「填满」。换设备、切尺寸或重新打开时不依赖旧屏幕的点数。
export type Crop = { zoom: number; x: number; y: number }
export type CropTarget = "logo" | "car" | "small" | "wide"
type Size = { width: number; height: number }
export const CROP_RATIO = { logo: 1, car: 2.2, small: 1, wide: 338 / 158 }
export const MAX_ZOOM = 4
export const CENTER: Crop = { zoom: 1, x: 0, y: 0 }

export function fitZoom(image: Size, target: CropTarget): number {
  const relative = image.width / image.height / CROP_RATIO[target]
  return Math.min(relative, 1 / relative)
}

export function minZoom(image: Size, target: CropTarget): number {
  return target === "car" || target === "logo" ? Math.min(0.5, fitZoom(image, target)) : 1
}

export function initialCrop(image: Size, target: CropTarget): Crop {
  // 车身侧视图通常比画框更宽，默认保留车头与车尾。竖向照片优先居中取景。
  return target === "logo" || (target === "car" && image.width / image.height >= 1.5)
    ? { ...CENTER, zoom: fitZoom(image, target) } : CENTER
}

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n))
}

export function limitCrop(image: Size, target: CropTarget, value: Crop): Crop {
  const relative = image.width / image.height / CROP_RATIO[target]
  const zoom = clamp(Number.isFinite(value.zoom) ? value.zoom : 1, minZoom(image, target), MAX_ZOOM)
  // 比画框大的轴禁止露边，小于画框时仅允许在透明余量内移动。
  const maxX = Math.abs(Math.max(1, relative) * zoom - 1) / 2
  const maxY = Math.abs(Math.max(1, 1 / relative) * zoom - 1) / 2
  return {
    zoom,
    x: clamp(Number.isFinite(value.x) ? value.x : 0, -maxX, maxX),
    y: clamp(Number.isFinite(value.y) ? value.y : 0, -maxY, maxY),
  }
}

export function zoomCrop(image: Size, target: CropTarget, value: Crop, nextZoom: number, anchor = { x: 0.5, y: 0.5 }): Crop {
  const zoom = clamp(nextZoom, minZoom(image, target), MAX_ZOOM)
  const ratio = zoom / value.zoom
  const x = value.x * ratio + (anchor.x - 0.5) * (1 - ratio)
  const y = value.y * ratio + (anchor.y - 0.5) * (1 - ratio)
  return limitCrop(image, target, { zoom, x, y })
}

export function placement(image: Size, target: CropTarget, crop: Crop, width: number) {
  const height = width / CROP_RATIO[target]
  const scale = Math.max(width / image.width, height / image.height) * crop.zoom
  return {
    frame: { width, height },
    shown: { width: image.width * scale, height: image.height * scale },
    offset: { x: width * crop.x, y: height * crop.y },
    scale,
  }
}

export function cropRect(image: Size, target: CropTarget, crop: Crop) {
  if (crop.zoom < 1) throw new Error("TRANSPARENT_CANVAS_REQUIRED")
  const { frame, offset, scale } = placement(image, target, crop, 1)
  const width = Math.min(image.width, frame.width / scale)
  const height = Math.min(image.height, frame.height / scale)
  return {
    x: clamp((image.width - width) / 2 - offset.x / scale, 0, image.width - width),
    y: clamp((image.height - height) / 2 - offset.y / scale, 0, image.height - height),
    width, height,
  }
}

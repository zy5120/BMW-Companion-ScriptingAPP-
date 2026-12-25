// 诊断只保留白名单分类和数值。不要持久化异常原文、堆栈、文件路径、网址或车辆数据。
export type Part = "car" | "logo" | "background" | "letters" | "meter"
export type ImageState = "ok" | "missing" | "default" | "stale" | "signature" | "changed" | "oversize" | "decode" | "read"
export type ImageProbe = (part: Part, state: ImageState, bytes?: number, image?: UIImage, fallback?: "legacy") => void
export type Images = Partial<Record<Part, { state: ImageState; fallback?: "legacy"; bytes?: number; w?: number; h?: number }>>
export type Fault = { code: string; line?: string }

export function classifyError(error: unknown): Fault {
  try {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : ""
    const known = /^(?:BMW_(?:HTTP|NON_JSON)_[1-5]\d\d|SESSION_(?:MISSING|EXPIRED)|VEHICLE_(?:STATE_INVALID|NOT_FOUND|LIST_EMPTY)|(?:WIDGET|LOCAL)_SNAPSHOT_WRITE_FAILED|WIDGET_RELOAD_FAILED|CONNECTED_SNAPSHOT_INVALID|SELECTION_CHANGED|ACCOUNT_CHANGED|BMW_RESPONSE_TOO_LARGE|SETTINGS_WRITE_FAILED)$/
    const name = error instanceof Error ? error.name : ""
    const code = known.test(message) ? message : /^(?:TypeError|ReferenceError|SyntaxError|RangeError|AbortError|TimeoutError)$/.test(name) ? name :
      /timed? ?out|timeout|超时/i.test(message) ? "TIMEOUT" :
      /offline|network connection|not connected to the internet|网络连接|已断开网络/i.test(message) ? "NETWORK" : "UNKNOWN"
    const file = error instanceof Error && typeof error.stack === "string"
      ? error.stack.slice(0, 1200).match(/(?:^|[\s/@(])((?:widget(?:-dashboard|-thumbnails|-images|-sync)?|bmw-client|refresh|storage|index|holiday-compat|map-snapshot|lock-screen)\.tsx?:\d{1,5}(?::\d{1,4})?)(?=[)\s]|$)/m) : null
    return file ? { code, line: file[1] } : { code }
  } catch { return { code: "UNKNOWN" } }
}

// 只量已使用的图片，不再解码一遍，也不保存 UIImage。
export function measureImages(images: Images): ImageProbe {
  return (part, state, bytes, image, fallback) => {
    try {
      const entry: Images[Part] = { state }
      if (fallback) entry.fallback = fallback
      if (bytes != null && Number.isFinite(bytes) && bytes > 0) entry.bytes = Math.round(bytes)
      if (image) {
        const scale = image.scale || 1
        const w = Math.round(image.width * scale), h = Math.round(image.height * scale)
        if (w > 0 && h > 0 && w <= 8192 && h <= 8192) { entry.w = w; entry.h = h }
      }
      images[part] = entry
    } catch {}
  }
}

// 图片作为 .scripting 包内资源分发。日常和锁屏组件不会加载整套节日原图。
import { Script } from "scripting"
import type { HolidayId } from "./holiday-calendar"

export function holidayWallpaper(id: HolidayId, small: boolean, light = false): UIImage | null {
  try {
    const name = `${id}-${light ? "light" : "dark"}-${small ? "small" : "wide"}`
    return UIImage.fromFile(`${Script.directory}/theme-art/${name}.jpg`)
  } catch { return null }
}

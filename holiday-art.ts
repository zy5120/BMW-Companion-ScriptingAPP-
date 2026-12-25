// 节日背景在打包时已按组件尺寸缩小。桌面组件仅向原生视图传路径，避免先创建两张 UIImage。
import { Script } from "scripting"
import type { HolidayId } from "./holiday-calendar"

export function holidayWallpaperPath(id: HolidayId, small: boolean, light = false): string | null {
  try {
    const path = `${Script.directory}/theme-art/${id}-${light ? "light" : "dark"}-${small ? "small" : "wide"}.jpg`
    return FileManager.existsSync(path) ? path : null
  } catch { return null }
}

// App 编辑预览只读当前选中的一张。
export function holidayWallpaper(id: HolidayId, small: boolean, light = false): UIImage | null {
  const path = holidayWallpaperPath(id, small, light)
  try { return path ? UIImage.fromFile(path) : null } catch { return null }
}

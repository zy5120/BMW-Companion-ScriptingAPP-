import { nextWindow, type HolidayId } from "./holiday-calendar"
import { isHolidayId } from "./holiday-themes"
import { savedSchedules } from "./holiday-sync"
import { scriptKeyNamespace } from "./storage"

type Today = { midnight: number; id: HolidayId | null; change: number }
const shared = { shared: true }
const key = () => "bmw.widget.holiday.today.v1." + scriptKeyNamespace()
const midnight = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()

// App 打开、假期表有更新、切回自动时，只保存当天选择和下次换装时间。
export function prepareToday(now = new Date()) {
  try {
    const selected = nextWindow(now, savedSchedules(now.getFullYear()))
    if (!selected) return
    const today: Today = { midnight: midnight(now), id: selected.id, change: selected.change.getTime() }
    Storage.set(key(), today, shared)
  } catch { /* 组件可自行按本地日期选择。 */ }
}

// 日期或时区变化时，按当前本地日历重算。无需打开 App，也无需等待联网。
export function autoTheme(now: Date) {
  try {
    const saved = Storage.get<Today>(key(), shared)
    if (saved && saved.midnight === midnight(now) && (saved.id === null || isHolidayId(saved.id))
      && Number.isFinite(saved.change) && saved.change > now.getTime() && saved.change - now.getTime() < 367 * 86_400_000) {
      return { id: saved.id, change: new Date(saved.change), cached: true }
    }
  } catch { /* 缓存异常仍读本地日历 */ }
  const active = nextWindow(now, savedSchedules(now.getFullYear()))
  return active ? { ...active, cached: false } : null
}

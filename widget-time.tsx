import { DateLabel, HStack, Text, type Color, type DynamicShapeStyle } from "scripting"
import type { VehicleSnapshot } from "./domain"
import { formatSyncTime } from "./formatters"

const minute = 60_000
const relativeWindow = 30 * minute

type UpdateTime = {
  text: string
  relativeTo?: number
  changeAt?: number
}

// 手动刷新和组件自动拉取都在成功后写入 fetchedAt。读缓存、车端上报和重绘都不重置这个时间。
export function widgetUpdateTime(snapshot: VehicleSnapshot, now = Date.now()): UpdateTime {
  const fetched = Date.parse(snapshot.fetchedAt)
  const age = now - fetched
  if (snapshot.source === "unavailable" || !Number.isFinite(age) || age < 0) {
    return { text: "更新时间未知" }
  }
  if (age < minute) return { text: "刚刚更新", changeAt: fetched + minute }
  // 按实际时差判断，恰好 30 分钟仍显示相对时间，30 分 01 秒已显示具体时刻。
  if (age <= relativeWindow) {
    return {
      text: Math.floor(age / minute) + "分钟之前",
      relativeTo: fetched,
      changeAt: fetched + relativeWindow + 1000,
    }
  }
  return { text: formatSyncTime(snapshot.fetchedAt, new Date(now)).replace(/更新$/, " 更新") }
}

// 支持原生相对时间的系统自行更新数字。无原生标签时沿用相同分界和整分钟文本。
export function WidgetTimeLabel({ time, size, color, lock = false }: {
  time: UpdateTime; size: number; color?: Color | DynamicShapeStyle; lock?: boolean
}) {
  if (time.relativeTo != null && typeof DateLabel !== "undefined") {
    return (
      <HStack spacing={0} font={size} foregroundStyle={color} opacity={lock ? 0.85 : 1}
        frame={{ maxWidth: size * 7.8, alignment: lock ? "trailing" : "leading" }} layoutPriority={lock ? 1 : 0}>
        <DateLabel date={new Date(time.relativeTo)} style="relative" lineLimit={1} minScaleFactor={0.65} monospacedDigit />
        <Text lineLimit={1} fixedSize={{ horizontal: true, vertical: false }}>之前</Text>
      </HStack>
    )
  }
  return (
    <Text font={size} foregroundStyle={color} opacity={lock ? 0.85 : 1} layoutPriority={lock ? 1 : 0}
      lineLimit={1} minScaleFactor={0.66} monospacedDigit>{time.text}</Text>
  )
}

// 只在当前脚本的共享存储内保存每个尺寸的最近两次运行和最近一次异常。
// 不传入快照、文件路径、组件参数、接口内容或原始异常文本。
import { scriptKeyNamespace } from "./storage"
import { Script } from "scripting"
import type { HolidayId } from "./holiday-calendar"
import type { WidgetAppearance } from "./domain"

export const FAMILY_NAMES = {
  systemSmall: "桌面小号", systemMedium: "桌面中号", systemLarge: "桌面大号",
  systemExtraLarge: "超大号", systemExtraLargePortrait: "超大号竖版",
  accessoryCircular: "锁屏圆形", accessoryRectangular: "锁屏矩形", accessoryInline: "锁屏单行",
  preview: "组件预览",
}
export type FamilyKey = keyof typeof FAMILY_NAMES
export const STAGES = {
  start: "读取设置", data: "刷新车况", theme: "准备主题", map: "加载地图",
  images: "读取小图", layout: "排版", submit: "提交组件", done: "已提交给系统",
}
export const DATA = {
  cache: "使用缓存", updated: "刷新成功", demo: "演示数据", missing: "无可用数据",
  timeout: "超时，沿用缓存", failed: "刷新失败，沿用缓存",
}
export const MAPS = {
  hidden: "已隐藏", none: "无位置", missing: "未加载", timeout: "超时",
  adaptive: "深浅双图", tiles: "瓦片", night: "矢量图", native: "系统底图",
}
export const BACKGROUNDS = {
  none: "默认", photo: "相册小图", color: "渐变", holiday: "节日小图",
  fallback: "缺图，使用底色", system: "透明或模糊", lock: "锁屏",
}

type Step = keyof typeof STAGES
type RenderRecord = {
  at: number; ms: number; stage: Step; version: string; family: FamilyKey
  appearance?: WidgetAppearance; theme?: HolidayId | null; background?: keyof typeof BACKGROUNDS
  data?: keyof typeof DATA; map?: keyof typeof MAPS; interval?: number; synced?: number
  car?: boolean; logo?: boolean; result?: "placeholder" | "error"
}
type Report = { latest?: RenderRecord; previous?: RenderRecord; issue?: RenderRecord }

function key(id: FamilyKey) {
  return "bmw.widget.report.v1." + scriptKeyNamespace() + "." + id
}
export function readReport(id: FamilyKey): Report {
  try {
    const report = Storage.get<Report>(key(id), { shared: true })
    if (report && typeof report === "object") return report
  } catch {}
  return {}
}

export function hasIssue(item: RenderRecord) {
  return !!item.result || item.stage !== "done" || item.data === "missing" || item.data === "failed" ||
    item.data === "timeout" || item.map === "timeout" || item.map === "missing" || item.background === "fallback" || (item.car === false && item.data !== "demo")
}

export function beginReport(family: string, preview: boolean) {
  if (!Object.prototype.hasOwnProperty.call(FAMILY_NAMES, family)) return
  const id = preview ? "preview" : family as FamilyKey
  const initial = readReport(id)
  const at = Date.now()
  const prev = initial.latest
  // 启动 App 后可能立即触发重绘，保留之前停在中途的记录。短时并发不判为中断。
  const previousIssue = prev && hasIssue(prev) && (prev.result || prev.stage === "done" || at - prev.at > 10000)
    ? prev : initial.issue
  // 系统展示结果对脚本不可见。即使本次和上次都已提交，也允许对比打开 App 前的记录。
  const previous = prev && (prev.stage === "done" || prev.result || at - prev.at > 10000) ? prev : initial.previous
  // 直接取安装包版本，组件无需加载 App 的全部历史更新日志。
  let version = ""
  try {
    const v = Script.metadata?.version
    if (v && /^\d+\.\d+\.\d+$/.test(v)) version = v
  } catch {}
  const item: RenderRecord = { family: family as FamilyKey, at, ms: 0, stage: "start", version }
  function save() {
    try {
      item.ms = Math.max(0, Date.now() - at)
      const issue = (item.result || item.stage === "done") && hasIssue(item) ? item : previousIssue
      const record: Report = { latest: { ...item } }
      if (previous) record.previous = previous
      if (issue) record.issue = { ...issue }
      Storage.set(key(id), record, { shared: true })
    } catch { /* 诊断记录不可用不能影响提交组件 */ }
  }
  save()
  return {
    mark(stage: Step, patch?: Partial<RenderRecord>) {
      Object.assign(item, patch, { stage })
      save()
    },
    fail(placeholder: boolean) {
      item.result = placeholder ? "placeholder" : "error"
      save()
    },
  }
}

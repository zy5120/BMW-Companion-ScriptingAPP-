// 只在 App 内调用。Storage.set 在后台持久化，写完后稍候再通知扩展。
// 重新提交已有快照不请求车辆接口，也不改变上次成功同步的时间。
import { prepareWidgetImages } from "./widget-images"
import { Widget } from "scripting"
import type { VehicleSnapshot } from "./domain"
import { classifyError, type Fault } from "./widget-diagnostics"
import { scriptKeyNamespace, loadRuntimeMode, loadConnectedSnapshot, loadSnapshot, loadWidgetSnapshot, saveConnectedSnapshot } from "./storage"

export const ACTIONS = {
  manual: "手动刷新", automatic: "打开首页自动刷新", status: "车辆状态刷新",
  appearance: "更改外观", retry: "重新提交", demo: "演示刷新",
}
type Action = keyof typeof ACTIONS
type Request = { at: number; action: Action; error?: Fault }
const requestKey = () => "bmw.widget.request.v1." + scriptKeyNamespace()

// 最近的 App 刷新请求与各尺寸的实际运行记录分开写，避免把 reloadAll 当成已显示。
function storeAction(entry: Request) {
  try { Storage.set(requestKey(), entry, { shared: true }) } catch {}
}
export function lastAction() {
  try {
    const item = Storage.get<Request>(requestKey(), { shared: true })
    if (item && Number.isFinite(item.at) && Object.prototype.hasOwnProperty.call(ACTIONS, item.action)) return item
  } catch {}
}
export function traceFailure(action: Action, error: unknown) {
  storeAction({ at: Date.now(), action, error: classifyError(error) })
}
export function requestReload(action: Action) {
  const at = Date.now()
  try { Widget.reloadAll() } catch { throw new Error("WIDGET_RELOAD_FAILED") }
  storeAction({ at, action })
}

function matches(expected: VehicleSnapshot, current: VehicleSnapshot) {
  return current.source === "network" && current.vin === expected.vin &&
    current.localVehicleId === expected.localVehicleId && Date.parse(current.fetchedAt) >= Date.parse(expected.fetchedAt)
}

export async function reloadAfterSync(next: VehicleSnapshot, action: Action = "manual") {
  await new Promise<void>(resolve => setTimeout(resolve, 220))
  if (next.source === "network") {
    if (loadRuntimeMode() !== "connected" || !matches(next, loadWidgetSnapshot())) {
      throw new Error("WIDGET_SNAPSHOT_WRITE_FAILED")
    }
  }
  requestReload(action)
}

export async function resubmitWidget() {
  const current = loadRuntimeMode() === "connected" ? loadConnectedSnapshot() ?? loadSnapshot() : loadSnapshot()
  if (current.source === "network") {
    const shared = loadWidgetSnapshot()
    if (shared.source === "network" && (shared.vin !== current.vin || shared.localVehicleId !== current.localVehicleId)) {
      throw new Error("SELECTION_CHANGED")
    }
    if (!matches(current, shared)) saveConnectedSnapshot(current)
  }
  if (current.source !== "unavailable") prepareWidgetImages(current.vin, true)
  await reloadAfterSync(current, "retry")
}

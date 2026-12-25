// 仅 App 引用。屏幕与复制的报告共用相同的白名单字段，不导出原始存储对象。
import { Script } from "scripting"
import { CURRENT_VERSION } from "./changelog"
import { holidayLabel, holidayMode, isHolidayId } from "./holiday-themes"
import { loadSettings, snapshotTimes } from "./storage"
import { ACTIONS, lastAction } from "./widget-sync"
import { BACKGROUNDS, DATA, FAMILY_NAMES, MAPS, STAGES, type FamilyKey, type RenderRecord } from "./widget-report"
import type { Fault, Part } from "./widget-diagnostics"

export const symptoms = ["白板 / 白屏", "图片或主题异常", "数据没刷新", "排版异常", "其他"]
const parts = { background: "背景图", car: "车图", logo: "车标", meter: "进度图", letters: "艺术字" }
const states = { ok: "已读取", default: "内置", stale: "还没生成组件图片", signature: "缺少图片校验记录", changed: "原图或组件图片已变更", oversize: "超出大小限制", decode: "解码失败", read: "读取异常", missing: "缺少文件" }
const colors = { system: "跟随系统", light: "浅色", dark: "深色" }
const phases = Object.keys(STAGES) as (keyof typeof STAGES)[]
const labels: Record<string, string> = {
  SESSION_EXPIRED: "登录已过期", SESSION_MISSING: "无法读取登录状态", TIMEOUT: "等待超时",
  TimeoutError: "等待超时", NETWORK: "网络不可用", AbortError: "请求已取消",
  BMW_RESPONSE_TOO_LARGE: "响应过大", VEHICLE_STATE_INVALID: "车况数据格式异常",
  VEHICLE_NOT_FOUND: "未找到所选车辆", VEHICLE_LIST_EMPTY: "没有可用车辆",
  ACCOUNT_CHANGED: "账号已变化", SELECTION_CHANGED: "请求期间切换了车辆或账号",
  LOCAL_SNAPSHOT_WRITE_FAILED: "车况保存失败", WIDGET_SNAPSHOT_WRITE_FAILED: "共享车况写入或核对失败",
  WIDGET_RELOAD_FAILED: "请求系统重绘失败", CONNECTED_SNAPSHOT_INVALID: "车况校验失败",
  SETTINGS_WRITE_FAILED: "保存设置失败", UNKNOWN: "未分类异常",
  TypeError: "类型错误", RangeError: "数值越界", ReferenceError: "引用错误", SyntaxError: "解析错误",
}

type Row = [string, string]
export type Block = { title: string; rows: Row[] }
type Finding = { title: string; hint: string; warning: boolean }
const result = (title: string, hint: string, warning = true): Finding => ({ title, hint, warning })

function time(value?: number) {
  if (!value || !Number.isFinite(value)) return "—"
  const d = new Date(value)
  const pad = (n: number) => String(n).padStart(2, "0")
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds())
}
const numeric = (n?: number) => Number.isFinite(n) && n! >= 0 ? Math.round(n!) : 0
function describe(error: Fault) {
  const http = /^BMW_(HTTP|NON_JSON)_([1-5]\d\d)$/.exec(error.code)
  if (http) return (http[1] === "NON_JSON" ? "响应非 JSON · HTTP " : "HTTP ") + http[2]
  const code = Object.prototype.hasOwnProperty.call(labels, error.code) ? error.code : "UNKNOWN"
  return labels[code] + " · " + code
}

export function findings(family: FamilyKey, symptom: string, run?: RenderRecord, historical = false) {
  const preview = family === "preview"
  const live = !historical && !preview
  const os = (Device.isiPad ? "iPadOS " : "iOS ") + (/^\d+(\.\d+){0,3}$/.test(Device.systemVersion) ? Device.systemVersion : "—")
  const title = (run && preview ? FAMILY_NAMES[run.family] + "预览" : FAMILY_NAMES[family]) + " · " + os
  const version = run && /^\d+\.\d+\.\d+$/.test(run.version) ? run.version : undefined
  const action = live ? lastAction() : undefined
  let times: ReturnType<typeof snapshotTimes> = {}
  let mode = "未读取"
  let storageFailed = false
  if (live) {
    try {
      times = snapshotTimes()
      const selected = holidayMode(loadSettings())
      mode = selected === "auto" ? "自动换装" : selected ? holidayLabel(selected) : "日常"
    } catch { storageFailed = true }
  }
  const waiting = run && !run.result && run.stage !== "done"
  const running = waiting && Date.now() - run.at < 10000
  const status = !run ? "尚无运行记录" : run.result === "placeholder" ? "已提交提示页" :
    run.result === "error" ? "提交失败" : running ? "运行中" : waiting ? "未记录到提交" : STAGES.done
  const summary: Row[] = [["脚本版本", "App " + CURRENT_VERSION + (run ? " · 组件 " + (version ?? "未知") : "")]]
  // 远程资源由 Scripting 管理。只显示来源是否匹配，不保存或复制实际网址。
  if (live) {
    try {
      const remote = Script.metadata?.remoteResource
      if (remote?.url) {
        const repo = "https://github.com/zy5120/BMW-Companion-ScriptingAPP-"
        const url = remote.url.replace(/\/$/, "").replace(/\.git$/i, "")
        summary.push(["远程资源", url.toLowerCase() === repo.toLowerCase() ? "项目 GitHub 仓库" : "其他来源"])
      }
    } catch {}
  }
  const sync: Row[] = []
  const details: Row[] = []
  const errors: Row[] = []
  const images: Row[] = []
  const steps: Row[] = []
  if (storageFailed) errors.push(["本机存储", "车况或设置读取异常"])
  if (action) {
    sync.push([ACTIONS[action.action],time(action.at)])
    if (action.error) errors.push(["App · " + ACTIONS[action.action], describe(action.error)])
    else sync.push(["请求重绘后",run && run.at >= action.at ? "该尺寸已有运行" : "暂无该尺寸运行记录"])
  }
  if (times.app) sync.push(["App 最近获取", time(times.app)])
  if (times.shared) sync.push(["当前共享车况", time(times.shared)])
  if (run?.synced) sync.push(["本次组件采用", time(run.synced)])
  if (run?.next) sync.push(["申请下次运行", time(run.next)])
  if (run?.interval) sync.push(["刷新间隔", numeric(run.interval) + " 分钟"])
  if (live) details.push(["当前设置", mode])
  let badImage = ""
  if (run) {
    summary.push(["运行时间",time(run.at)], ["最后一步", (STAGES[run.stage] ?? "—") + " · " + numeric(run.ms) + " ms"])
    if (run.selection) summary.push(["主题模式", run.selection === "auto" ? run.calendarFailed ? "自动 · 日历异常" : run.preparedToday ? "自动 · App 已选" : "自动 · 本地日历"
      : run.selection === "fixed" ? "手动固定" : run.selection === "preview" ? "预览" : "关闭"])
    if (run.theme !== undefined) summary.push(["当时主题", isHolidayId(run.theme) ? holidayLabel(run.theme) : "日常"])
    if (run.data) summary.push(["车况",DATA[run.data]])
    if (run.quality) details.push(["图片清晰度", run.quality === "original" ? "原画" : run.quality === "clear" ? "清晰" : "轻量"])
    if (run.modeChanged) details.push(["请求期间", "外观设置有变化"])
    if (run.width && run.height) details.push(["显示尺寸", numeric(run.width) + " × " + numeric(run.height) + " pt"])
    if (run.appearance) details.push(["配色", run.background === "lock" ? "系统配色" : colors[run.appearance] + (run.appearance === "system" && run.resolved ? " → " + colors[run.resolved] : "")])
    if (run.background) details.push(["背景", BACKGROUNDS[run.background]])
    if (run.map) details.push(["地图",MAPS[run.map]])
    if (run.car != null) details.push(["图片", (run.car ? "车图已加载" : "占位图标") + (run.logo ? " · 自定义车标" : " · 内置车标")])
    let bytes = 0, pixels = 0
    for (const id of Object.keys(parts) as Part[]) {
      const image = run.pictures?.[id]
      if (!image) continue
      const name = parts[id], partsInfo: string[] = []
      if (image.state !== "ok" || !image.bytes) partsInfo.push(states[image.state])
      if (image.state !== "ok" && image.state !== "default" && !(id === "car" && run.data === "demo")) {
        badImage ||= name + " · " + states[image.state]
        errors.push([name,states[image.state]])
      }
      if (image.fallback === "legacy") partsInfo.push("沿用已有小图")
      if (image.bytes) {
        partsInfo.push(numeric(image.bytes) + " B")
        if (image.state === "ok") bytes += numeric(image.bytes)
      }
      if (image.w && image.h) {
        partsInfo.push(numeric(image.w) + "×" + numeric(image.h))
        if (image.state === "ok") pixels += numeric(image.w) * numeric(image.h)
      }
      images.push([name,partsInfo.join(" · ")])
    }
    if (bytes) images.push(["已统计文件合计",bytes + " B"])
    if (pixels) images.push(["已知像素估算", Math.ceil(pixels * 4 / 1024) + " KiB"])
    for (const phase of phases) {
      const fault = run.faults?.[phase]
      if (fault) {
        errors.push([STAGES[phase],describe(fault)])
        if (fault.line && /^[a-z-]+\.tsx?:\d{1,5}(:\d{1,4})?$/.test(fault.line)) errors.push(["脚本位置",fault.line])
      }
      const start = run.steps?.[phase]
      if (start == null || phase === "done") continue
      const end = phases.slice(phases.indexOf(phase) + 1).map(key => run.steps?.[key]).find(v => v != null)
      steps.push([STAGES[phase], end != null ? numeric(end - start) + " ms" : waiting ? "未记录到结束" : numeric(run.ms - start) + " ms"])
    }
    if (run.calendarFailed && !run.faults?.theme) errors.push(["选择主题","日历异常"])
    if (run.data === "timeout" && !run.faults?.data) errors.push(["车况","超时"])
    if (run.map === "timeout" && !run.faults?.map) errors.push(["地图","超时"])
    if (run.map === "missing") errors.push(["地图","底图未返回"])
    if (run.background === "fallback" && !run.pictures?.background) errors.push(["背景","缺图，已用底色"])
  }
  function assess(): Finding {
    if (storageFailed) return result("本机存储读取异常", "本次无法完整核对车况和设置，请稍后重新读取记录。")
    if (action?.error && (!run || action.at >= run.at)) return result("App 刷新未完成", describe(action.error) + "。请先检查车况页。")
    if (!run) return result(status, preview ? "请先打开组件预览。" : "请在组件中选择「BMW MINI 小助手」并打开「远程更新」，再点重新读取记录。")
    if (run.result) return result(status, "出错步骤为「" + STAGES[run.stage] + "」。" + (run.result === "placeholder" ? "已尝试用提示页代替车况。" : "提示页也未能提交。"))
    if (waiting) return result(status,"最后记录在「" + STAGES[run.stage] + "」。" + (running ? "请稍后重新读取记录。" : "记录在这里中断，具体原因尚不明确。"), !running)
    if (version && version !== CURRENT_VERSION && live) return result("组件仍是之前的版本", "打开新版小助手运行一次，再重新提交到桌面。")
    if (times.app && (!times.shared || times.app > times.shared)) return result("共享车况尚未跟上", "App 有更新的车况，请点「重新提交到桌面」后再查看记录。")
    if (times.shared && (!run.synced || times.shared > run.synced)) return result("组件尚未采用最新车况", "请对照下方时间。如果刚刚刷新，请稍后重新读取记录。")
    if (action && !action.error && action.at > run.at) return result("重绘后暂无新记录", "系统尚未记录该尺寸的新一次运行，请稍后重新读取。")
    if (run.data === "failed" || run.data === "timeout" || run.data === "missing") return result(DATA[run.data], "请在车况页下拉刷新，并查看下方错误记录。")
    if (run.calendarFailed) return result("节日日历读取异常", "可以手动固定同一主题，对比自动模式的结果。")
    if (run.background === "system") return result("系统背景模式已开启","请先关闭透明或模糊背景，再对比普通组件。")
    if (badImage || run.background === "fallback") return result(badImage || "背景未能载入","请先运行一次小助手生成小图，再重新提交。")
    if (run.map === "timeout" || run.map === "missing") return result("地图未能载入","请在停车位置页更新组件地图。")
    if (run.faults && Object.keys(run.faults).length) return result("提交前出现过异常", "已提交组件，请查看下方「错误与降级」中的步骤和原因。")
    if (symptom === "数据没刷新" && times.shared && times.shared === run.synced) return result("组件已采用最新共享车况","若桌面仍显示旧时间，请对比「本次组件采用」与实际画面。系统可能稍后重绘。",false)
    if (symptom === "白板 / 白屏" && run.quality && run.quality !== "compact") return result("已提交，显示结果未知","若仍白屏，可在「自定义外观 → 图片清晰度」选「轻量」后对比。脚本无法确认系统最终画面。",false)
    if (symptom === "白板 / 白屏" && run.theme && run.background !== "simple" && run.background !== "lock") return result("已提交，显示结果未知","若仍白屏，可打开「简洁节日模式」对比。当前记录无法确认系统是否因内存不足中止。",false)
    return result("本次组件运行未捕获错误","已提交给系统，脚本无法确认屏幕最终显示的画面。",false)
  }
  const blocks: Block[] = [{ title:"本次运行", rows:summary },{ title:"错误与降级",rows:errors },
    { title:"刷新时间",rows:sync },{ title:"组件外观",rows:details },{ title:"图片用量",rows:images },{ title:"分步耗时",rows:steps }]
  const finding = assess()
  const report = [title, status, finding.title, finding.hint,
    ...blocks.filter(b => b.rows.length).flatMap(b => [b.title, ...b.rows.map(row => row.join("  "))])]
  return { title, status, finding, blocks, text:report.join("\n") }
}

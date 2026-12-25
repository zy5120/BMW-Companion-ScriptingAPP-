import {
  type Color,
  type DynamicImageSource,
  GeometryReader,
  Image,
  Rectangle,
  Script,
  Text,
  VStack,
  Widget,
  ZStack,
} from "scripting"
import type { VehicleSnapshot, WidgetAppearance } from "./domain"
import { fixedGreeting, getHoliday, nextHolidayChange, type HolidayId } from "./holiday-calendar"
import { savedSchedules, syncSchedules } from "./holiday-sync"
import { holidayMode, HOLIDAYS, isHolidayId } from "./holiday-themes"
import { holidayWallpaperPath } from "./holiday-art"
import { dashboardStyle, SmallWidget, MediumWidget, StatusBoard } from "./widget-dashboard"
import { letteringPath } from "./holiday-lettering"
import { loadWidgetCar, loadWidgetLogo, widgetWallpaperPath } from "./widget-images"
import { resolveWallpaperKind, wallpaperGradient } from "./wallpaper"
import { beginReport } from "./widget-report"
import { widgetUpdateTime } from "./widget-time"
import { isLockScreenFamily, LockScreenWidget } from "./lock-screen"
import { refreshConnectedSnapshot, isLoginRequired } from "./refresh"
import { loadAdaptiveWidgetMap, WidgetMapView, type WidgetMap } from "./map-snapshot"
import {
  loadRuntimeMode,
  loadSettings,
  loadWidgetSnapshot,
  parseWidgetParameter,
  resolvePrivacy,
  widgetAppearance,
} from "./storage"

const ACCENT = "#166DFF"
const CARD_BG = { light: "#F6F8FC", dark: "#111827" } as any
const SUB_BG = "tertiarySystemBackground"

// 与壁纸状态使用同一渲染周期，每次运行根据设备当地日期和预览参数重算。
let HOLIDAY: HolidayId | null = null
let SHOW_GREETING = false

// 系统模式把两套资源交给 Scripting，在同一条时间线内随实际显示环境切换。
// 原来的强制深色开关和手动预览都使用固定值，不受环境二次覆盖。
let APPEARANCE: WidgetAppearance = "system"

function adaptive<T>(light: T, dark: T): T | DynamicImageSource<T> {
  return APPEARANCE === "system" ? { light, dark } : APPEARANCE === "dark" ? dark : light
}

function themedWallpaper(id: HolidayId, small: boolean): string | DynamicImageSource<string> | null {
  if (APPEARANCE !== "system") return holidayWallpaperPath(id, small, APPEARANCE === "light")
  const light = holidayWallpaperPath(id, small, true)
  const dark = holidayWallpaperPath(id, small, false)
  // 任一张缺失，使用同样支持深浅切换的渐变，避免文字与背景同色。
  return light && dark ? { light, dark } : null
}

// 透明 PNG 保留 A、O、D 的字腔。与壁纸同样交给系统切换深浅色，缺图时使用原生文字。
function themedLetters(id: HolidayId): string | DynamicImageSource<string> | null {
  try {
    const load = (light: boolean) => letteringPath(id, light)
    if (APPEARANCE !== "system") return load(APPEARANCE === "light")
    const light = load(true)
    const dark = load(false)
    return light && dark ? { light, dark } : null
  } catch { return null }
}

function deepLink(route: "overview" | "status" | "location"): string {
  return Script.createRunURLScheme("BMW MINI Linker", { route })
}

// 组件刷新失败标志：刷新失败时沿用旧数据，但界面需明确提示（刷新失败/旧数据）
let WIDGET_REFRESH_FAILED = false

// 只在大号组件的接缝处混合两层。普通卡片和颜色渐变用现有容器底色，
// 图片主题用对应的收边色。自定义照片用深色底，与白色状态文字保持对比。
function imageEdgeColor() {
  return HOLIDAY ? adaptive<Color>(HOLIDAYS[HOLIDAY].dayBase, HOLIDAYS[HOLIDAY].base) : "#111827"
}

function BlendedMap({ map, photo }: { map: WidgetMap; photo: boolean }) {
  return (
    <GeometryReader>
      {({ size: { width, height } }) => {
        const fade = Math.min(0.24, 42 / Math.max(1, height))
        return (
          <ZStack frame={{ width, height }} clipped>
            {photo ? <Rectangle fill={imageEdgeColor()} frame={{ width, height }} /> : null}
            <ZStack
              frame={{ width, height }}
              mask={
                <Rectangle frame={{ width, height }} fill={{
                  startPoint: "top", endPoint: "bottom",
                  stops: [
                    { color: "rgba(0,0,0,0)", location: 0 },
                    { color: "rgba(0,0,0,0.15)", location: fade * 0.25 },
                    { color: "rgba(0,0,0,0.52)", location: fade * 0.5 },
                    { color: "rgba(0,0,0,0.86)", location: fade * 0.75 },
                    { color: "#000000", location: fade },
                    { color: "#000000", location: 1 },
                  ],
                }} />
              }
            >
              <WidgetMapView map={map} />
            </ZStack>
          </ZStack>
        )
      }}
    </GeometryReader>
  )
}

function LargeWidget({ style, snapshot, car, logo, mapImage, privacy, infoHeight, wallpaper, wallpaperDim }: {
  style: ReturnType<typeof dashboardStyle>
  snapshot: VehicleSnapshot
  car: UIImage | null
  logo: UIImage | null
  mapImage: WidgetMap | null
  privacy: boolean
  // 与中号组件一致的车辆信息可用高度
  infoHeight: number
  // 图片壁纸：只铺在上半部分（与中号一模一样的可视区域）
  wallpaper?: string | DynamicImageSource<string> | null
  wallpaperDim?: number
}) {
  // 信息区固定成中号同样的高度，剩下的空间全部给地图（地图高度由布局自动算）
  const infoBlockHeight = infoHeight + 20
  return (
    <VStack
      spacing={0}
      frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}
      widgetURL={style.widgetURL}
      widgetBackground={style.widgetBackground}
      foregroundStyle={style.darkColor("label")}
    >
      {/* 模块一：车辆信息（与中号组件完全一致的高度、排版和背景图） */}
      <ZStack frame={{ maxWidth: Infinity, height: infoBlockHeight }} clipped>
        {wallpaper ? (
          <GeometryReader>
            {(proxy) => (
              <ZStack alignment="bottom" frame={{ width: proxy.size.width, height: proxy.size.height }} clipped>
                <Image
                  filePath={wallpaper}
                  widgetAccentedRenderingMode={HOLIDAY ? "fullColor" : undefined}
                  resizable
                  scaleToFill
                  frame={{ width: proxy.size.width, height: proxy.size.height }}
                  allowsHitTesting={false}
                />
                <Rectangle
                  fill={`rgba(0,0,0,${wallpaperDim ?? 0.35})` as any}
                  frame={{ width: proxy.size.width, height: proxy.size.height }}
                />
                {!privacy && mapImage ? (
                  <Rectangle
                    frame={{ width: proxy.size.width, height: 9 }} fill={imageEdgeColor()}
                    mask={<Rectangle fill={{ colors: ["clear", "#000000"], startPoint: "top", endPoint: "bottom" }} />}
                    allowsHitTesting={false}
                  />
                ) : null}
              </ZStack>
            )}
          </GeometryReader>
        ) : null}
        <VStack spacing={8} padding={10} frame={{ maxWidth: Infinity, height: infoBlockHeight }}>
          <StatusBoard style={style} snapshot={snapshot} car={car} logo={logo} privacy={privacy} height={infoHeight} />
        </VStack>
      </ZStack>

      {/* 模块二：地图（占满剩余高度） */}
      {!privacy && mapImage ? (
        <BlendedMap map={mapImage} photo={!!wallpaper} />
      ) : (
        <VStack
          alignment="center"
          spacing={4}
          frame={{ maxWidth: Infinity, maxHeight: Infinity }}
          background={style.darkColor(SUB_BG)}
        >
          <Image systemName={privacy ? "eye.slash.fill" : "map.fill"} font={22} foregroundStyle={style.darkColor("secondaryLabel")} />
          <Text font={9} foregroundStyle={style.darkColor("secondaryLabel")}>{privacy ? "地图已隐藏" : snapshot.location ? "地图暂不可用" : "位置不可用"}</Text>
        </VStack>
      )}
    </VStack>
  )
}

// 组件自动刷新：保存的快照超过设定间隔 → 向 BMW 拉取最新车况；
// 任何失败（离线/会话失效/接口错误）都回退到已有快照，但会在界面上标记“刷新失败”。
async function refreshWidgetSnapshotIfStale(snapshot: VehicleSnapshot, lockScreen: boolean): Promise<VehicleSnapshot> {
  if (snapshot.source === "network") {
    const cached = Date.parse(snapshot.cachedAt)
    const fetched = Date.parse(snapshot.fetchedAt)
    const age = Date.now() - (lockScreen ? Math.min(cached, fetched) : cached)
    // 刷新间隔可在「设置 → 刷新间隔」自定义（默认 30 分钟）
    const intervalMinutes = loadSettings().refreshIntervalMinutes ?? 30
    if (Number.isFinite(age) && age >= 0 && age < intervalMinutes * 60_000 && (!lockScreen || Math.max(cached, fetched) <= Date.now())) return snapshot
  }
  try {
    return await refreshConnectedSnapshot()
  } catch {
    WIDGET_REFRESH_FAILED = true
    return snapshot
  }
}

// 组件扩展的运行时间有限。所有等待共享一个截止时间，慢请求不能阻止本次提交。
// 每个任务单独降级，出错时仍能使用其他已经就绪的内容。
const RENDER_BUDGET_MS = 5200
async function withinBudget<T>(job: () => Promise<T>, ms: number, fallback: T, onTimeout?: () => void): Promise<T> {
  if (ms <= 0) {
    onTimeout?.()
    return fallback
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      job(),
      new Promise<T>(resolve => {
        timer = setTimeout(() => {
          onTimeout?.()
          resolve(fallback)
        }, ms)
      }),
    ])
  } catch {
    return fallback
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function main() {
  let report: ReturnType<typeof beginReport>
  try {
    WIDGET_REFRESH_FAILED = false
    const deadline = Date.now() + RENDER_BUDGET_MS
    let timedOut = false
    const retrySoon = () => { timedOut = true }
    const family = Widget.family
    const parameter = parseWidgetParameter(Widget.parameter)
    report = beginReport(family, !!parameter.holidayPreview || !!parameter.appearancePreview)
    let snapshot = loadWidgetSnapshot()
    const initial = snapshot
    const settings = loadSettings()
    APPEARANCE = parameter.appearancePreview === "light" || parameter.appearancePreview === "dark"
      ? parameter.appearancePreview : widgetAppearance(settings)

    // 锁屏仅读本地日历，使用原生单色图标，不读取桌面背景、车图或地图。
    const lockScreen = isLockScreenFamily(family)
    const systemDrawnBackground = Widget.isTransparentBackground === true ||
      (Widget as any).isTransparentMode === true || (Widget as any).isBlurMode === true
    const themedSize = family === "systemSmall" || family === "systemMedium" || family === "systemLarge"
    const allowTheme = lockScreen || (themedSize && !systemDrawnBackground)
    const privacy = resolvePrivacy(parameter, settings)
    const mode = allowTheme ? holidayMode(settings, parameter.holidayPreview) : null
    const automatic = mode === "auto"
    report?.mark("data", { appearance: APPEARANCE, interval: settings.refreshIntervalMinutes ?? 30 })
    // 日历和车况同时开始。节假日表没有及时返回，就沿用内置日历和已保存的假期表。
    const calendar = !lockScreen && automatic && !privacy && !parameter.holidayPreview
      ? withinBudget(() => syncSchedules(new Date(), true), 350, false) : null
    if (loadRuntimeMode() === "connected") {
      const previous = snapshot
      snapshot = await withinBudget(
        () => refreshWidgetSnapshotIfStale(previous, lockScreen),
        Math.min(lockScreen ? 2600 : 4100, deadline - Date.now()), previous,
        () => { WIDGET_REFRESH_FAILED = true; retrySoon() },
      )
    }
    if (calendar) await calendar
    const now = new Date()
    // 节日样式预览展示完整效果。「跟随当前设置」与桌面相同，固定模式仅读本地日历。
    const fixed = mode && mode !== "auto" && !isHolidayId(parameter.holidayPreview) ? mode : null
    const schedules = automatic || fixed ? savedSchedules(now.getFullYear()) : undefined
    HOLIDAY = mode === "auto" ? getHoliday(now, schedules) : mode
    const greeting = fixed ? fixedGreeting(fixed, now, schedules) : null
    SHOW_GREETING = greeting?.visible ?? !!HOLIDAY
    const intervalMinutes = settings.refreshIntervalMinutes ?? 30
    const synced = Date.parse(snapshot.fetchedAt)
    report?.mark("theme", {
      theme: HOLIDAY,
      data: snapshot.source === "unavailable" ? "missing" : snapshot.source !== "network" ? "demo"
        : WIDGET_REFRESH_FAILED ? (timedOut ? "timeout" : "failed") : initial === snapshot ? "cache" : "updated",
      ...(snapshot.source === "network" && Number.isFinite(synced) ? { synced } : {}),
    })
    const boundary = automatic ? nextHolidayChange(now, schedules) : greeting?.change
    // 换装或祝福语变化时，向 WidgetKit 请求在当地午夜重排。车况仍遵守原刷新间隔。
    const present = (view: Parameters<typeof Widget.present>[0]) => {
      const clock = Date.now()
      const period = intervalMinutes * 60_000
      let next = Math.min(clock + period, boundary?.getTime() ?? Infinity)
      if (!WIDGET_REFRESH_FAILED && snapshot.source === "network") {
        // 显示切换和网络刷新使用独立的时间。只重绘时仍沿用原快照的到期点。
        const cached = Date.parse(snapshot.cachedAt)
        const last = lockScreen ? Math.min(cached, Date.parse(snapshot.fetchedAt)) : cached
        const due = last + period
        if (due > clock) next = Math.min(next, due)
        if (!lockScreen || family === "accessoryRectangular") {
          const change = widgetUpdateTime(snapshot, clock).changeAt
          if (change != null) next = Math.min(next, change)
        }
      }
      if (timedOut) next = Math.min(next, clock + 5 * 60_000)
      report?.mark("submit")
      Widget.present(view, { reloadPolicy: { policy: "after", date: new Date(next) } })
      report?.mark("done")
    }
    if (lockScreen) {
      report?.mark("layout", { background: "lock" })
      present(<LockScreenWidget family={family} url={deepLink("overview")} snapshot={snapshot}
        privacy={privacy} holiday={SHOW_GREETING ? HOLIDAY : null}
        interval={intervalMinutes} failed={WIDGET_REFRESH_FAILED} loginRequired={isLoginRequired()} />)
      return
    }
    const wallpaperKind = systemDrawnBackground || HOLIDAY
      ? "none"
      : resolveWallpaperKind(settings)
    const wallpaper = HOLIDAY
      ? themedWallpaper(HOLIDAY, family === "systemSmall")
      : wallpaperKind === "photo" ? widgetWallpaperPath(family === "systemSmall" ? "small" : "wide") : null
    const dim = HOLIDAY ? 0 : Math.min(0.85, Math.max(0, settings.wallpaperDim ?? 0.35))
    const gradient = HOLIDAY && !wallpaper
      ? adaptive(
          wallpaperGradient(HOLIDAYS[HOLIDAY].dayBase, HOLIDAYS[HOLIDAY].dayGlow),
          wallpaperGradient(HOLIDAYS[HOLIDAY].base, HOLIDAYS[HOLIDAY].glow),
        )
      : wallpaperKind === "color" ? wallpaperGradient(settings.wallpaperColorTop, settings.wallpaperColorBottom) : null
    // 车图、车标只读 App 已经处理的小图。冷启动或缓存缺失时仍然可以显示车况。
    const large = family === "systemLarge" || family === "systemExtraLarge"
    const needsMap = large && !privacy && !!snapshot.location
    report?.mark(needsMap ? "map" : "images", {
      background: systemDrawnBackground ? "system" : HOLIDAY ? (wallpaper ? "holiday" : "fallback")
        : wallpaperKind === "photo" && !wallpaper ? "fallback" : wallpaperKind,
    })
    let mapTimeout = false
    const mapImage = needsMap
      ? await withinBudget(() => loadAdaptiveWidgetMap(snapshot, APPEARANCE), deadline - Date.now(), null,
          () => { mapTimeout = true; retrySoon() })
      : null
    if (large) report?.mark("images", {
      map: privacy ? "hidden" : !snapshot.location ? "none" : mapTimeout ? "timeout" : mapImage?.kind ?? "missing",
    })
    const available = snapshot.source !== "unavailable"
    const car = available ? loadWidgetCar(snapshot.vin) : null
    // 显式传 null 让 BrandLogo 使用原生图形，避免回读 App 高清成品。
    const logo = available ? loadWidgetLogo(snapshot.vin) : null
    report?.mark("layout", { car: !!car, logo: !!logo })

    // 中/大号共用同一块信息区高度：按组件宽度推算中号的可用高度（约 0.4675 × 宽 - 上下内边距）
    const displaySize = Widget.displaySize
    const displayWidth = displaySize && displaySize.width > 0 ? displaySize.width : 338
    const blockHeight = family === "systemMedium" && displaySize?.height > 0
      ? displaySize.height : Math.round(displayWidth * 0.4675)
    const infoHeight = Math.max(104, blockHeight - 20)

    const style = dashboardStyle({
      settings,
      appearance: APPEARANCE,
      kind: wallpaper ? "photo" : gradient ? "color" : "none",
      holiday: HOLIDAY,
      showGreeting: SHOW_GREETING,
      failed: WIDGET_REFRESH_FAILED,
      themedLetters,
      widgetURL: deepLink("overview"),
      widgetBackground: wallpaper ? undefined : gradient ?? adaptive(CARD_BG.light, CARD_BG.dark),
    })
    let content
    switch (family) {
      case "systemSmall":
        content = <SmallWidget style={style} snapshot={snapshot} car={car} logo={logo} />
        break
      case "systemMedium":
        content = <MediumWidget style={style} snapshot={snapshot} car={car} logo={logo} privacy={privacy} infoHeight={infoHeight} />
        break
      case "systemLarge":
      case "systemExtraLarge":
        content = (
          <LargeWidget
            style={style}
            snapshot={snapshot}
            car={car} logo={logo}
            mapImage={mapImage}
            privacy={privacy}
            infoHeight={infoHeight}
            wallpaper={wallpaper}
            wallpaperDim={dim}
          />
        )
        break
      default:
        content = <SmallWidget style={style} snapshot={snapshot} car={car} logo={logo} />
    }

    // 自定义壁纸：小/中号铺满整个组件；大号只铺上半部分（在 LargeWidget 内部处理，与中号可视区域一致）
    if (wallpaper && family !== "systemLarge" && family !== "systemExtraLarge") {
      const baseContent = content
      content = (
        <GeometryReader>
          {(proxy) => {
            const width = proxy.size.width
            const height = proxy.size.height
            return (
              <ZStack frame={{ width, height }} clipped>
                <Image filePath={wallpaper} widgetAccentedRenderingMode={HOLIDAY ? "fullColor" : undefined} resizable scaleToFill frame={{ width, height }} clipped />
                <Rectangle fill={`rgba(0,0,0,${dim})` as any} frame={{ width, height }} />
                {baseContent}
              </ZStack>
            )
          }}
        </GeometryReader>
      )
    }

    present(content)
  } catch {
    // 组件渲染失败兑底：展示最小占位，避免组件直接空白/无法添加
    report?.fail(false)
    console.warn("widget render failed")
    try {
      const family = Widget.family
      Widget.present(
        isLockScreenFamily(family)
          ? <LockScreenWidget family={family} url={deepLink("overview")} />
          : <VStack
          alignment="center"
          spacing={6}
          padding={12}
          frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "center" }}
          widgetBackground={CARD_BG}
          foregroundStyle="secondaryLabel"
        >
          <Image systemName="car.side.fill" font={30} foregroundStyle={HOLIDAY ? adaptive<Color>(HOLIDAYS[HOLIDAY].dayAccent, HOLIDAYS[HOLIDAY].accent) : ACCENT} />
          <Text font={11}>打开小助手刷新车况</Text>
        </VStack>,
        { reloadPolicy: { policy: "after", date: new Date(Date.now() + 5 * 60 * 1000) } },
      )
      report?.fail(true)
    } catch {}
  } finally {
    Script.exit()
  }
}

void main()

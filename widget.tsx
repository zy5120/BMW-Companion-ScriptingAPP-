import type { ImageQuality } from "./domain"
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
import { autoTheme } from "./holiday-window"
import { fixedGreeting, type HolidayId } from "./holiday-calendar"
import { savedSchedules } from "./holiday-sync"
import { holidayMode, HOLIDAYS, isHolidayId } from "./holiday-themes"
import { holidayRenderer, preparedBackground, type HolidayImage } from "./holiday-compat"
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
  widgetImageQuality,
  loadRuntimeMode,
  loadSettings,
  loadWidgetSnapshot, latestWidgetSnapshot,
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

// 默认模式交给系统切换深浅色。iOS 17 节日画面在下方按本次外观选择一套素材。
// 原来的强制深色开关和手动预览都使用固定值，不受环境二次覆盖。
let APPEARANCE: WidgetAppearance = "system"

function adaptive<T>(light: T, dark: T): T | DynamicImageSource<T> {
  return APPEARANCE === "system" ? { light, dark } : APPEARANCE === "dark" ? dark : light
}

function themedWallpaper(id: HolidayId, small: boolean, quality: ImageQuality): string | DynamicImageSource<string> | null {
  if (APPEARANCE !== "system") return holidayWallpaperPath(id, small, APPEARANCE === "light", quality)
  const light = holidayWallpaperPath(id, small, true, quality)
  const dark = holidayWallpaperPath(id, small, false, quality)
  // 任一张缺失，使用同样支持深浅切换的渐变，避免文字与背景同色。
  return light && dark ? { light, dark } : null
}

// 透明 PNG 保留 A、O、D 的字腔。与壁纸同样交给系统切换深浅色，缺图时使用原生文字。
function themedLetters(id: HolidayId, quality: ImageQuality): string | DynamicImageSource<string> | null {
  try {
    const load = (light: boolean) => letteringPath(id, light, quality === "original")
    if (APPEARANCE !== "system") return load(APPEARANCE === "light")
    const light = load(true)
    const dark = load(false)
    return light && dark ? { light, dark } : null
  } catch { return null }
}

function deepLink(route: "overview" | "status" | "location"): string {
  return Script.createRunURLScheme(Script.name || "BMW MINI Linker", { route })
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

function LargeWidget({ style, snapshot, car, logo, mapImage, privacy, infoHeight, wallpaper, wallpaperDim, prepared, width }: {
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
  prepared: HolidayImage | null
  width: number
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
        {prepared ? (
          <Image image={prepared} renderingMode="original" resizable scaleToFill
            frame={{ width, height: infoBlockHeight }} allowsHitTesting={false} />
        ) : wallpaper ? (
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
        <BlendedMap map={mapImage} photo={!!wallpaper || !!prepared} />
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
async function refreshWidgetSnapshotIfStale(snapshot: VehicleSnapshot, lockScreen: boolean, fault?: (error: unknown) => void): Promise<VehicleSnapshot> {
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
  } catch (error) {
    fault?.(error)
    WIDGET_REFRESH_FAILED = true
    return snapshot
  }
}

// 组件扩展的运行时间有限。所有等待共享一个截止时间，慢请求不能阻止本次提交。
// 每个任务单独降级，出错时仍能使用其他已经就绪的内容。
const RENDER_BUDGET_MS = 5200
async function withinBudget<T>(job: () => Promise<T>, ms: number, fallback: T, onTimeout?: () => void, onError?: (error: unknown) => void): Promise<T> {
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
  } catch (error) {
    onError?.(error)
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
    const priorSettings = loadSettings()
    const size = Widget.displaySize
    report?.mark("data", {
      interval: priorSettings.refreshIntervalMinutes ?? 30,
      ...(size?.width > 0 && size.height > 0 ? {width: Math.round(size.width), height: Math.round(size.height)} : {}),
    })

    // 锁屏仅读本地日历，使用原生单色图标，不读取桌面背景、车图或地图。
    const lockScreen = isLockScreenFamily(family)
    const systemDrawnBackground = Widget.isTransparentBackground === true ||
      (Widget as any).isTransparentMode === true || (Widget as any).isBlurMode === true
    const themedSize = family === "systemSmall" || family === "systemMedium" || family === "systemLarge"
    const allowTheme = lockScreen || (themedSize && !systemDrawnBackground)
    if (loadRuntimeMode() === "connected") {
      const previous = snapshot
      snapshot = await withinBudget(
        () => refreshWidgetSnapshotIfStale(previous, lockScreen, error => { if (!timedOut) report?.fault(error) }),
        Math.min(lockScreen ? 2600 : 4100, deadline - Date.now()), previous,
        () => { WIDGET_REFRESH_FAILED = true; report?.fault("timeout"); retrySoon() }, report?.fault,
      )
    }
    // 车况请求期间可能已切换固定主题、深浅色或隐私选项。使用等待后的设置。
    const settings = loadSettings()
    const quality = widgetImageQuality(settings)
    const previousMode = allowTheme ? holidayMode(priorSettings, parameter.holidayPreview) : null
    APPEARANCE = parameter.appearancePreview === "light" || parameter.appearancePreview === "dark"
      ? parameter.appearancePreview : widgetAppearance(settings)
    const privacy = resolvePrivacy(parameter, settings)
    const mode = allowTheme ? holidayMode(settings, parameter.holidayPreview) : null
    const automatic = mode === "auto"
    const selection = parameter.holidayPreview ? "preview" : automatic ? "auto" : mode ? "fixed" : "off"
    report?.mark("theme", { selection, appearance: APPEARANCE, interval: settings.refreshIntervalMinutes ?? 30,
      modeChanged: mode !== previousMode || widgetAppearance(priorSettings) !== widgetAppearance(settings) ||
        priorSettings.holidaySimple !== settings.holidaySimple || widgetImageQuality(priorSettings) !== quality,
      ...(!lockScreen ? { quality } : {}),
    })
    // 联网更新假期表留给 App。自动只做一次本地选择，之后与手动共用同一条绘制路径。
    // 假期表有问题时仍提交日常车况，不让辅助功能挡住整个组件。
    const now = new Date()
    let boundary: Date | undefined
    let calendarFailed = false
    let preparedToday = false
    HOLIDAY = isHolidayId(mode) ? mode : null
    SHOW_GREETING = !!HOLIDAY && isHolidayId(parameter.holidayPreview)
    try {
      if (automatic) {
        const window = autoTheme(now)
        preparedToday = !!window?.cached
        HOLIDAY = window?.id ?? null
        SHOW_GREETING = !!HOLIDAY
        boundary = window?.change
      } else if (HOLIDAY && !SHOW_GREETING) {
        const greeting = fixedGreeting(HOLIDAY, now, savedSchedules(now.getFullYear()))
        SHOW_GREETING = greeting?.visible ?? false
        boundary = greeting?.change ?? undefined
      }
    } catch (error) { calendarFailed = true; report?.fault(error) }
    const intervalMinutes = settings.refreshIntervalMinutes ?? 30
    let adopted = false
    function reconcile() {
      const latest = latestWidgetSnapshot(snapshot)
      if (latest !== snapshot) {
        snapshot = latest
        adopted = true
        WIDGET_REFRESH_FAILED = false
      }
    }
    function syncReport() {
      const synced = Date.parse(snapshot.fetchedAt)
      return {
        data: snapshot.source === "unavailable" ? "missing" : snapshot.source !== "network" ? "demo"
          : adopted ? "adopted" : WIDGET_REFRESH_FAILED ? (timedOut ? "timeout" : "failed") : initial === snapshot ? "cache" : "updated",
        ...(snapshot.source === "network" && Number.isFinite(synced) ? { synced } : {}),
      } as const
    }
    reconcile()
    report?.mark(lockScreen ? "layout" : "art", { theme: HOLIDAY, calendarFailed, preparedToday, ...syncReport() })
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
      report?.mark("submit", { next, ...syncReport() })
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
    const small = family === "systemSmall"
    const renderer = HOLIDAY ? holidayRenderer(settings.holidaySimple) : "standard"
    // iOS 17 和原画档本次只准备一种外观，避免同一条时间线同时携带深、浅两份图片。
    // 保留用户设置，下一次运行按当时的系统外观重新选择。
    if ((renderer === "prepared" || (HOLIDAY && quality === "original")) && APPEARANCE === "system") {
      APPEARANCE = Device.colorScheme === "dark" ? "dark" : "light"
    }
    const prepared = HOLIDAY && renderer === "prepared" ? preparedBackground(HOLIDAY, small, APPEARANCE, report?.probe, quality) : null
    const wallpaper = HOLIDAY
      ? renderer === "standard" ? themedWallpaper(HOLIDAY, small, quality) : null
      : wallpaperKind === "photo" ? widgetWallpaperPath(small ? "small" : "wide", report?.probe, quality) : null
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
      ...(HOLIDAY && APPEARANCE !== "system" ? { resolved: APPEARANCE } : {}),
      background: systemDrawnBackground ? "system" : HOLIDAY ? renderer === "simple" ? "simple" :
        prepared ? "prepared" : wallpaper ? "holiday" : "fallback"
        : wallpaperKind === "photo" && !wallpaper ? "fallback" : wallpaperKind,
    })
    let mapTimeout = false
    let mapImage = needsMap
      ? await withinBudget(() => loadAdaptiveWidgetMap(snapshot, APPEARANCE), deadline - Date.now(), null,
          () => { mapTimeout = true; report?.fault("timeout"); retrySoon() }, report?.fault)
      : null
    if (needsMap) {
      const oldLocation = snapshot.location
      reconcile()
      if (oldLocation?.latitude !== snapshot.location?.latitude || oldLocation?.longitude !== snapshot.location?.longitude) {
        mapImage = null
      }
    }
    if (large) report?.mark("images", {
      map: privacy ? "hidden" : !snapshot.location ? "none" : mapTimeout ? "timeout" : mapImage?.kind ?? "missing",
    })
    const available = snapshot.source !== "unavailable"
    const car = available ? loadWidgetCar(snapshot.vin, report?.probe, quality) : null
    // 显式传 null 让 BrandLogo 使用原生图形，避免回读 App 高清成品。
    const logo = available ? loadWidgetLogo(snapshot.vin, report?.probe, quality) : null
    report?.mark("layout", { car: !!car, logo: !!logo })

    // 中/大号共用同一块信息区高度：按组件宽度推算中号的可用高度（约 0.4675 × 宽 - 上下内边距）
    const displaySize = Widget.displaySize
    const displayWidth = displaySize && displaySize.width > 0 ? displaySize.width : 338
    const blockHeight = family === "systemMedium" && displaySize?.height > 0
      ? displaySize.height : Math.round(displayWidth * 0.4675)
    const infoHeight = Math.max(104, blockHeight - 20)

    const container = prepared && !large
    const url = deepLink("overview")
    const style = dashboardStyle({
      settings, renderer, probe: report?.probe,
      appearance: APPEARANCE,
      kind: wallpaper ? "photo" : gradient ? "color" : "none",
      holiday: HOLIDAY,
      showGreeting: SHOW_GREETING,
      failed: WIDGET_REFRESH_FAILED,
      themedLetters: id => themedLetters(id, quality),
      widgetURL: container ? undefined : url,
      widgetBackground: wallpaper || container ? undefined : gradient ?? adaptive(CARD_BG.light, CARD_BG.dark),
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
            prepared={prepared} width={displayWidth}
          />
        )
        break
      default:
        content = <SmallWidget style={style} snapshot={snapshot} car={car} logo={logo} />
    }

    // 自定义壁纸：小/中号铺满整个组件；大号只铺上半部分（在 LargeWidget 内部处理，与中号可视区域一致）
    if (prepared && !large) {
      // 明确根视图尺寸和底色。直接提交小图和数据，避免交给系统后再执行布局回调。
      const width = displaySize?.width > 0 ? displayWidth : small ? 158 : displayWidth
      const height = displaySize?.height > 0 ? displaySize.height : small ? width : blockHeight
      content = (
        <ZStack frame={{ width, height }} clipped widgetBackground={gradient ?? imageEdgeColor()} widgetURL={url}>
          <Image image={prepared} renderingMode="original" resizable scaleToFill
            frame={{ width, height }} allowsHitTesting={false} />
          {content}
        </ZStack>
      )
    } else if (wallpaper && !large) {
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
  } catch (error) {
    report?.fault(error)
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

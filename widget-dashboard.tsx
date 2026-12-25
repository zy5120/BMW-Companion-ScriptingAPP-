// 桌面与 App 内实时预览共用这套车况布局。此模块不启动组件、不刷新车况、不读取车图。
import {
  type Color,
  type CommonViewProps,
  type DynamicImageSource,
  type VirtualNode,
  HStack,
  Image,
  Spacer,
  SVG,
  Text,
  VStack,
  ZStack,
} from "scripting"
import type { CompanionSettings, VehicleSnapshot, WallpaperKind, WidgetAppearance } from "./domain"
import type { WallpaperVariant } from "./assets"
import type { HolidayId } from "./holiday-calendar"
import type { ImageProbe } from "./widget-diagnostics"
import { HOLIDAYS } from "./holiday-themes"
import { preparedLettering, preparedMeter, type HolidayRenderer } from "./holiday-compat"
import { meterSVG } from "./holiday-meter"
import { widgetUpdateTime, WidgetTimeLabel } from "./widget-time"
import { BrandLogo } from "./brand-logo"
import { batteryPercentOf, consumptionDisplay, doorWindowStatus, fuelPercentOf, lockInfo, primaryEnergyPercent, displaySafety } from "./formatters"
import { widgetAppearance } from "./storage"
import { isLightGradient } from "./wallpaper"

const ACCENT = "#166DFF"

// 深色背景（图片壁纸 / 深色渐变）下的文字颜色
function whiteText(name: string): any {
  switch (name) {
    case "label": return "#FFFFFF"
    case "secondaryLabel": return "rgba(255,255,255,0.78)"
    case "tertiaryLabel": return "rgba(255,255,255,0.55)"
    case "secondarySystemBackground": return "rgba(0,0,0,0.28)"
    case "tertiarySystemBackground": return "rgba(0,0,0,0.34)"
    default: return name
  }
}

// 浅色渐变背景下的文字颜色（固定深色，不跟随系统深浅色）
function darkText(name: string): any {
  switch (name) {
    case "label": return "#111827"
    case "secondaryLabel": return "rgba(17,24,39,0.62)"
    case "tertiaryLabel": return "rgba(17,24,39,0.45)"
    case "secondarySystemBackground": return "rgba(255,255,255,0.45)"
    case "tertiarySystemBackground": return "rgba(255,255,255,0.55)"
    default: return name
  }
}

interface DashboardOptions {
  settings: CompanionSettings
  kind: WallpaperKind
  appearance: WidgetAppearance
  renderer?: HolidayRenderer
  probe?: ImageProbe
  holiday?: HolidayId | null
  showGreeting?: boolean
  failed?: boolean
  themedLetters?: (id: HolidayId) => string | DynamicImageSource<string> | null
  widgetURL?: string
  widgetBackground?: CommonViewProps["widgetBackground"]
}

// 每个预览都有自己的配色。设置页、裁切页和桌面可独立渲染，不依赖最后一次写入的全局变量。
export function dashboardStyle({
  settings, kind, appearance, holiday = null, showGreeting = false, failed = false,
  renderer = "standard", probe, themedLetters, widgetURL, widgetBackground,
}: DashboardOptions) {
  const lightGradient = kind === "color" && isLightGradient(settings.wallpaperColorTop, settings.wallpaperColorBottom)
  function adaptive<T>(light: T, dark: T): T | DynamicImageSource<T> {
    return appearance === "system" ? { light, dark } : appearance === "dark" ? dark : light
  }

  function widgetAccent() {
    return holiday ? adaptive<Color>(HOLIDAYS[holiday].dayAccent, HOLIDAYS[holiday].accent) : ACCENT
  }

  function stateColors() {
    return holiday ? {
      driving: adaptive<Color>("#035CA4", "#65C9FF"),
      locked: adaptive<Color>("#006642", "#61EEA8"),
      unknown: adaptive<Color>("#526277", "#C5CAD2"),
      unlocked: adaptive<Color>("#B22431", "#FF776C"),
    } : { driving: "#0A84FF", locked: "#30D158", unknown: "#8E8E93", unlocked: "#FF453A" }
  }

  function warningColor() {
    return holiday ? adaptive<Color>("#99460C", "#FF9F0A") : "#FF9F0A"
  }

  function pillBackground() {
    return adaptive<Color>("rgba(255,255,255,0.89)", "rgba(4,19,38,0.68)")
  }

  function lockTint(info: ReturnType<typeof lockInfo>) {
    const colors = stateColors()
    return info.driving ? colors.driving : info.unknown ? colors.unknown : info.locked ? colors.locked : colors.unlocked
  }

  // 当前组件是否处于深色背景上（决定 MINI 字标是否反白）
  function onDarkSurface(): boolean | "system" {
    if (!holiday && kind !== "none") return !lightGradient
    return appearance === "system" ? "system" : appearance === "dark"
  }

  function darkColor(name: string): any {
    if (holiday) {
      switch (name) {
        case "label": return adaptive("#112339", "#FFFFFF")
        case "secondaryLabel": return adaptive("#405368", "rgba(255,255,255,0.78)")
        case "tertiaryLabel": return adaptive("#526277", "rgba(255,255,255,0.65)")
        case "secondarySystemBackground":
        case "tertiarySystemBackground": return adaptive("#E3ECF5", "#192738")
      }
    }
    if (kind === "photo") return whiteText(name)
    if (kind === "color") return lightGradient ? darkText(name) : whiteText(name)
    if (appearance === "system") return name
    if (appearance === "light") return darkText(name)
    switch (name) {
      case "label": return "#FFFFFF"
      case "secondaryLabel": return "rgba(235,235,245,0.6)"
      case "tertiaryLabel": return "rgba(235,235,245,0.3)"
      case "secondarySystemBackground": return "#1C1C1E"
      case "tertiarySystemBackground": return "#2C2C2E"
      default: return name
    }
  }

  function tirePairColor(status?: string): any {
    if (status === "warning") return warningColor()
    if (status === "unknown") return stateColors().unknown
    return darkColor("label")
  }

  return {
    settings, appearance, renderer, probe, holiday, showGreeting, failed, themedLetters, widgetURL, widgetBackground,
    adaptive, widgetAccent, stateColors, warningColor, pillBackground, lockTint,
    onDarkSurface, darkColor, tirePairColor,
  }
}

type DashboardStyle = ReturnType<typeof dashboardStyle>

interface BoardProps {
  style: DashboardStyle
  snapshot: VehicleSnapshot
  car: UIImage | null
  // 编辑车图时在原本的车图位置呈现裁切草稿，不必在拖动过程中编码或写入新图片。
  carContent?: VirtualNode
  logo?: UIImage | null
  logoContent?: VirtualNode
}

function consumptionText(snapshot: VehicleSnapshot, settings: CompanionSettings): string | undefined {
  // 按设置选择类别：上次行程 / 本月平均（实际数据来自哪个周期就显示哪个，与主程序一致）
  const mode = settings.fuelConsumptionMode ?? "lastTrip"
  const display = consumptionDisplay(snapshot, mode)
  const raw = display?.text
  // 没有油耗数据时返回 undefined，由调用方直接隐藏油耗项
  if (raw == null) return undefined
  // 中号/大号组件空间有限，去掉“/100km”后缀（如 L/100km → L，kWh/100km → kWh；
  // 混动的字符串油耗同样去掉，如 “6.5 L/100km · 14.2 kWh/100km” → “6.5 L · 14.2 kWh”）。
  return raw.replace(/\/100km/g, "")
}

// 按车型返回“油量/电量”文本：燃油车→%，纯电车→%，混动车→L/%。
function energySecondaryText(snapshot: VehicleSnapshot): string {
  const e = snapshot.energy
  const liters = e.remainingLiters != null ? `${Math.round(e.remainingLiters)}L` : ""
  const pctValue = e.type === "electric" ? batteryPercentOf(snapshot)
    : e.type === "fuel" ? fuelPercentOf(snapshot)
    : primaryEnergyPercent(snapshot)
  const percent = pctValue != null ? `${Math.round(pctValue)}%` : ""
  switch (e.type) {
    case "electric": return percent || "—"
    case "hybrid": return liters && percent ? `${liters}/${percent}` : liters || percent || "—"
    // 燃油车剩余油量显示百分比（宝马接口升数不一定返回，百分比总能取到），升数仅作兜底
    case "fuel": return percent || liters || "—"
    default: return liters || percent || "—"
  }
}

// 按车型返回能源图标：纯电→闪电，燃油/混动→加油机。
function energyIcon(snapshot: VehicleSnapshot): string {
  return snapshot.energy.type === "electric" ? "bolt.fill" : "fuelpump.fill"
}

// ---------- 通用小部件 ----------

// 车标对齐车型行的中心。小号和紧凑布局留 20pt，其余布局给足 22pt。
function LogoView({ style, snapshot, logo, logoContent, size }: Pick<BoardProps, "style" | "snapshot" | "logo" | "logoContent"> & { size: number }) {
  if (logoContent) {
    return <ZStack frame={{ width: size, height: size }} clipped>{logoContent}</ZStack>
  }
  return <BrandLogo brand={snapshot.identity.brand} size={size} onDark={style.onDarkSurface()} vin={snapshot.vin} custom={logo} />
}

function CarView({ style, car, carContent, maxHeight = 108 }: Pick<BoardProps, "style" | "car" | "carContent"> & { maxHeight?: number }) {
  return (
    <ZStack frame={{ maxWidth: Infinity, maxHeight }}>
      {carContent ?? (car ? (
        // iOS 会单独给桌面组件着色。仅保留车图的原色和透明通道，背景仍由系统处理。
        <Image image={car} renderingMode="original" widgetAccentedRenderingMode="fullColor"
          resizable scaleToFit frame={{ maxWidth: Infinity, maxHeight }} />
      ) : (
        <Image systemName="car.side.fill" font={46} foregroundStyle={style.widgetAccent()} />
      ))}
    </ZStack>
  )
}

function TirePair({ style, label, tire }: { style: DashboardStyle; label: string; tire?: { pressureBar?: number; status?: string } }) {
  return (
    <HStack spacing={3} frame={{ maxWidth: Infinity, alignment: "leading" }}>
      <Text font={9} foregroundStyle={style.darkColor("secondaryLabel")}>{label}</Text>
      <Spacer minLength={0} />
      <Text font={10} fontWeight="semibold" foregroundStyle={style.tirePairColor(tire?.status)}>
        {tire?.pressureBar != null ? tire.pressureBar.toFixed(1) : "—"}
      </Text>
    </HStack>
  )
}

function HolidayGreeting({ style, id }: { style: DashboardStyle; id: HolidayId }) {
  return (
    <HStack spacing={3} foregroundStyle={style.widgetAccent()}>
      <Image systemName="sparkles" font={9} />
      <Text font={9} fontWeight="medium" lineLimit={1} minScaleFactor={0.8}>{HOLIDAYS[id].greeting}</Text>
    </HStack>
  )
}

// 燃油车、电车与混动车的图案始终和旁边显示的数字采用同一个数据源。
function HolidayEnergy({ style, id, snapshot, small = false, compact = false }: {
  style: DashboardStyle
  id: HolidayId; snapshot: VehicleSnapshot; small?: boolean; compact?: boolean
}) {
  const pct = primaryEnergyPercent(snapshot)
  const energy = pct == null ? undefined : Math.round(pct)
  const bitmap = style.renderer === "prepared" && energy != null ? preparedMeter(id, energy, style.appearance, style.probe) : null
  const night = style.renderer === "standard" ? meterSVG(id, energy) : ""
  const code = night ? style.adaptive(meterSVG(id, energy, true), night) : ""
  const width = small ? 103 : 138
  const range = snapshot.energy.rangeKm
  const fontSize = small || compact ? 14 : 16
  const icon = snapshot.energy.type !== "fuel" && batteryPercentOf(snapshot) != null
    ? "bolt.fill" : energyIcon(snapshot)
  return (
    <VStack alignment="leading" spacing={0} frame={{ width, alignment: "leading" }}>
      <HStack spacing={3} frame={{ width }}>
        <HStack alignment="firstTextBaseline" spacing={2}>
          <Text font={fontSize} fontWeight="bold" lineLimit={1} minScaleFactor={0.7}>{range ?? "—"}</Text>
          <Text font={10}>km</Text>
        </HStack>
        <Spacer minLength={0} />
        <Image systemName={icon} font={10} foregroundStyle={style.widgetAccent()} />
        <Text font={small || compact ? 12 : 14} fontWeight="semibold" minScaleFactor={0.58} lineLimit={1}>
          {energySecondaryText(snapshot)}
        </Text>
      </HStack>
      {bitmap ? (
        <Image image={bitmap} renderingMode="original" resizable
          frame={{ width, height: small ? 12 : compact ? 13 : 16 }} />
      ) : code ? (
        <SVG code={code} renderingMode="original" widgetAccentedRenderingMode="fullColor" resizable
          frame={{ width, height: small ? 12 : compact ? 13 : 16 }} />
      ) : null}
    </VStack>
  )
}

// ---------- 小号 ----------

export function SmallWidget({ style, snapshot, car, carContent, logo, logoContent }: BoardProps) {
  const { holiday, showGreeting } = style
  const info = lockInfo(snapshot)
  // 与中/大号保持一致：优先用显示名称（自定义名称已由 loadWidgetSnapshot 覆盖到 displayName）
  const model = snapshot.identity.displayName
  const rangeText = snapshot.energy.rangeKm != null ? `${snapshot.energy.rangeKm}km` : "—km"
  const fuelText = energySecondaryText(snapshot)
  return (
    <VStack
      alignment="leading"
      spacing={holiday ? 3 : 6}
      padding={10}
      frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}
      widgetURL={style.widgetURL}
      widgetBackground={style.widgetBackground}
      foregroundStyle={style.darkColor("label")}
    >
      {/* 右上角保留品牌标志，行驶时下方不再重复显示汽车图标。 */}
      <HStack spacing={4}>
        <Text font={holiday ? 19 : "title3"} fontWeight="bold" lineLimit={1} minScaleFactor={0.5}>
          {model}
        </Text>
        <Spacer minLength={0} />
        <LogoView size={20} style={style} snapshot={snapshot} logo={logo} logoContent={logoContent} />
      </HStack>
      <HStack alignment="top" spacing={2}>
        {holiday ? <HolidayEnergy style={style} id={holiday} snapshot={snapshot} small /> : (
          <HStack spacing={4}>
            <Image systemName={energyIcon(snapshot)} font={9} foregroundStyle={style.widgetAccent()} />
            <Text font="caption" foregroundStyle={style.darkColor("secondaryLabel")} lineLimit={1} minScaleFactor={0.7}>
              {`${rangeText}/${fuelText}`}
            </Text>
          </HStack>
        )}
        <Spacer minLength={0} />
        {!info.driving ? (
          <ZStack frame={{ width: 20, height: 16 }}>
            <Image systemName={info.locked ? "lock.shield.fill" : "xmark.shield.fill"}
              font={12} frame={{ width: 16, height: 16 }}
              foregroundStyle={style.lockTint(info) as any}
              background={holiday ? style.pillBackground() : "clear"} clipShape="circle" accessibilityLabel={info.text} />
          </ZStack>
        ) : null}
      </HStack>
      <Spacer minLength={0} />
      <CarView style={style} car={car} carContent={carContent} />
      <HStack spacing={3}>
        {holiday && showGreeting ? <HolidayGreeting style={style} id={holiday} /> : null}
        <Spacer minLength={0} />
        <WidgetTimeLabel time={widgetUpdateTime(snapshot)} size={9} color={style.darkColor("secondaryLabel")} />
      </HStack>
    </VStack>
  )
}

// ---------- 中号 ----------

// 车况行：图标靠左、数值靠右（无文字标签，图标即可示意）
function StatCard({ style, icon, value, tone }: { style: DashboardStyle; icon: string; value: string; tone?: string }) {
  return (
    <HStack spacing={3} frame={{ maxWidth: Infinity, alignment: "leading" }}>
      <Image systemName={icon} font={9} foregroundStyle={style.widgetAccent()} frame={{ width: 13 }} />
      <Spacer minLength={0} />
      <Text font={10} fontWeight="semibold" lineLimit={1} minScaleFactor={0.6} foregroundStyle={style.darkColor(tone ?? "label")}>{value}</Text>
    </HStack>
  )
}

// 状态胶囊：绿=正常 / 橙=异常
function StatusPill({ style, safe, text }: { style: DashboardStyle; safe: boolean; text: string }) {
  const { holiday } = style
  const color = safe ? style.stateColors().locked : style.warningColor()
  const icon = safe ? "checkmark.shield.fill" : "exclamationmark.triangle.fill"
  return (
    <HStack spacing={3} padding={{ horizontal: 7, vertical: holiday ? 1 : 3 }} background={holiday ? style.pillBackground() : `${color}1A` as any} clipShape={{ type: "capsule", style: "continuous" }}>
      <Image systemName={icon} font={9} foregroundStyle={color as any} />
      <Text font={9} fontWeight="semibold" foregroundStyle={color as any} lineLimit={1} minScaleFactor={0.72}>{text.length > 12 && text.includes("车门") && text.includes("车窗") ? "车门和车窗未关闭" : text}</Text>
    </HStack>
  )
}

// 中号与大号上半部分共用。
export function StatusBoard({ style, snapshot, car, carContent, logo, logoContent, privacy, height, stretch = false }: BoardProps & {
  privacy: boolean
  // 固定整体高度（大号用：与中号可用高度一致）
  height?: number
  // 不固定高度但需要撑满可用空间（中号用）
  stretch?: boolean
}) {
  const { holiday, showGreeting, settings, failed, themedLetters } = style
  const dw = doorWindowStatus(snapshot)
  const consumption = consumptionText(snapshot, settings)
  const safety = displaySafety(snapshot, settings.refreshIntervalMinutes ?? 30, failed)
  // 节日只决定字形，平日固定主题也保留两行普通字。
  const decorate = holiday && showGreeting && safety.safe
  const prepared = holiday && decorate && style.renderer === "prepared"
    ? preparedLettering(holiday, style.appearance, style.probe, settings.imageQuality === "original") : null
  const lettering = holiday && decorate && style.renderer === "standard" && themedLetters ? themedLetters(holiday) : null
  const compact = !!holiday && height != null && height < 135
  const tight = !!holiday && height != null && height < 149
  const expand = height != null || stretch
  const heightLimit = expand ? { maxHeight: Infinity } : {}
  return (
    <VStack
      spacing={holiday ? 1 : 3}
      frame={height != null
        ? { maxWidth: Infinity, height, alignment: "topLeading" }
        : { maxWidth: Infinity, alignment: "topLeading" }}
    >
      {/* 头部：车型 + 车牌 + logo（整行） */}
      <HStack spacing={6} frame={{ maxWidth: Infinity, alignment: "leading" }}>
        <Text font={holiday ? (compact ? 17 : 19) : "title3"} fontWeight="bold" lineLimit={1} minScaleFactor={0.6}>
          {snapshot.identity.displayName}
        </Text>
        {holiday && showGreeting ? <HolidayGreeting style={style} id={holiday} /> : null}
        <Spacer minLength={0} />
        {settings.showPlate !== false && (snapshot.identity.plate || snapshot.identity.plateMasked) ? (
          <Text font={8} foregroundStyle={style.darkColor("secondaryLabel")} lineLimit={1} minScaleFactor={0.6}
            padding={holiday ? { horizontal: 4, vertical: 2 } : 0}
            background={holiday ? style.pillBackground() : "clear"}
            clipShape={{ type: "rect", cornerRadius: 4 }}>{snapshot.identity.plate ?? snapshot.identity.plateMasked ?? ""}</Text>
        ) : null}
        <LogoView size={compact ? 20 : 22} style={style} snapshot={snapshot} logo={logo} logoContent={logoContent} />
      </HStack>

      {/* 主体：左信息 + 右车图 */}
      <HStack spacing={12} frame={{ maxWidth: Infinity, alignment: "leading", ...heightLimit }}>
        {/* 左列：车况 + 胎压 + 定位 + 刷新时间 */}
        <VStack alignment="leading" spacing={holiday ? (compact ? 0 : tight ? 1 : 2) : 6} frame={{ width: 138, alignment: "topLeading", ...heightLimit }}>
          {holiday ? <HolidayEnergy style={style} id={holiday} snapshot={snapshot} compact={tight} /> : null}
          {/* 总里程 | 油耗 */}
          <HStack spacing={8} frame={{ maxWidth: Infinity, alignment: "leading" }}>
            <StatCard style={style} icon="gauge.with.dots.needle.67percent" value={snapshot.mileageKm != null ? `${snapshot.mileageKm.toLocaleString()}㎞` : "—"} />
            {consumption != null ? <StatCard style={style} icon="flame.fill" value={consumption} /> : null}
          </HStack>
          {/* 日常布局沿用原续航与油量行，节日布局已将两项置顶。 */}
          {!holiday ? (
            <HStack spacing={8} frame={{ maxWidth: Infinity, alignment: "leading" }}>
              <StatCard style={style} icon="map" value={snapshot.energy.rangeKm != null ? `${snapshot.energy.rangeKm}㎞` : "—㎞"} />
              <StatCard style={style} icon={energyIcon(snapshot)} value={energySecondaryText(snapshot)} />
            </HStack>
          ) : null}
          {/* 第三、四行：胎压 2×2（左上=左前 / 右上=右前 / 左下=左后 / 右下=右后） */}
          {snapshot.tires ? (
            <HStack spacing={8} frame={{ maxWidth: Infinity, alignment: "leading" }}>
              <VStack alignment="leading" spacing={2} frame={{ maxWidth: Infinity, alignment: "leading" }}>
                <TirePair style={style} label="左前" tire={snapshot.tires?.frontLeft} />
                <TirePair style={style} label="左后" tire={snapshot.tires?.rearLeft} />
              </VStack>
              <VStack alignment="leading" spacing={2} frame={{ maxWidth: Infinity, alignment: "leading" }}>
                <TirePair style={style} label="右前" tire={snapshot.tires?.frontRight} />
                <TirePair style={style} label="右后" tire={snapshot.tires?.rearRight} />
              </VStack>
            </HStack>
          ) : (settings.noTiresLine1 || settings.noTiresLine2) ? (
            <VStack alignment="leading" spacing={2}>
              {settings.noTiresLine1 ? <Text font={9} foregroundStyle={style.darkColor("secondaryLabel")} lineLimit={1}>{settings.noTiresLine1}</Text> : null}
              {settings.noTiresLine2 ? <Text font={9} foregroundStyle={style.darkColor("secondaryLabel")} lineLimit={1}>{settings.noTiresLine2}</Text> : null}
            </VStack>
          ) : null}
          {/* 第五行：定位 */}
          <HStack spacing={3} frame={{ maxWidth: Infinity, alignment: "leading" }}>
            <Image systemName="location.fill" font={9} foregroundStyle={style.darkColor("secondaryLabel")} />
            <Text font={9} foregroundStyle={style.darkColor("secondaryLabel")} lineLimit={compact ? 1 : 2} frame={{ maxWidth: Infinity, height: compact ? 12 : 22, alignment: "leading" }}>{privacy ? "位置已隐藏" : (snapshot.location?.address ?? "位置不可用")}</Text>
          </HStack>
          {/* 弹性空隙：可扩展时把最后一行压到底部 */}
          {expand ? <Spacer minLength={0} /> : null}
          {/* 第六行：刷新时间 + 锁车状态 */}
          <HStack spacing={3} frame={{ maxWidth: Infinity, alignment: "leading" }}>
            <Image systemName="clock.fill" font={9} foregroundStyle={style.darkColor("secondaryLabel")} />
            <WidgetTimeLabel time={widgetUpdateTime(snapshot)} size={9} color={style.darkColor("secondaryLabel")} />
            <Spacer minLength={0} />
            <LockBadge style={style} snapshot={snapshot} reported={safety.reportTime} />
          </HStack>
        </VStack>

        {/* 右列：节日艺术字与日常水印共用一处。它们都在车图后方，不挤占底部提示。 */}
        <ZStack frame={{ maxWidth: Infinity, ...heightLimit }} padding={{ leading: 5 }}>
          {prepared ? (
            <VStack alignment="leading" spacing={0} frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}>
              <Image image={prepared} renderingMode="original" resizable
                frame={{ width: 72, height: 58 }} accessibilityLabel="ALL GOOD" />
            </VStack>
          ) : lettering ? (
            <VStack alignment="leading" spacing={0} frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}>
              {/* 沿用原生两行文字的实际排版尺寸。只覆盖字形，外层才撑满右列。 */}
              <Text font={24} fontWeight="bold" lineLimit={2} foregroundStyle="clear"
                accessibilityLabel="ALL GOOD"
                overlay={
                  <Image filePath={lettering}
                    renderingMode="original" widgetAccentedRenderingMode="fullColor" resizable />
                }
              >
                {"ALL\nGOOD"}
              </Text>
            </VStack>
          ) : safety.safe ? (
            <Text
              font={24}
              fontWeight="bold"
              lineLimit={2}
              frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}
            >
              {"ALL\nGOOD"}
            </Text>
          ) : null}
          <VStack alignment="center" spacing={0} frame={{ maxWidth: Infinity, maxHeight: Infinity }} padding={{ top: 4 }}>
            <CarView style={style} car={car} carContent={carContent} maxHeight={76} />
          </VStack>
          <HStack frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "bottom" }}>
            <Spacer minLength={0} />
            <StatusPill style={style} safe={dw.safe && !failed} text={failed ? "刷新失败" : dw.text} />
          </HStack>
        </ZStack>
      </HStack>
    </VStack>
  )
}

export function MediumWidget({ style, snapshot, car, carContent, logo, logoContent, privacy, infoHeight }: BoardProps & {
  privacy: boolean
  infoHeight: number
}) {
  return (
    <VStack
      spacing={0}
      padding={10}
      frame={{ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }}
      widgetURL={style.widgetURL}
      widgetBackground={style.widgetBackground}
      foregroundStyle={style.darkColor("label")}
    >
      <StatusBoard style={style} snapshot={snapshot} car={car} carContent={carContent} logo={logo} logoContent={logoContent} privacy={privacy} height={infoHeight} />
    </VStack>
  )
}

function LockBadge({ style, snapshot, reported }: { style: DashboardStyle; snapshot: VehicleSnapshot; reported?: string }) {
  const { holiday } = style
  const info = lockInfo(snapshot)
  const color = style.lockTint(info)
  const icon = info.driving ? "car.fill" : info.locked ? "lock.shield.fill" : "xmark.shield.fill"
  return (
    <HStack spacing={3} padding={{ horizontal: 7, vertical: holiday ? 1 : 3 }} background={holiday ? style.pillBackground() : `${color}1A` as any} clipShape={{ type: "capsule", style: "continuous" }}>
      <Image systemName={icon} font={9} foregroundStyle={color as any} />
      <Text font={9} fontWeight="semibold" lineLimit={1} minScaleFactor={0.7} foregroundStyle={color as any}
        accessibilityLabel={reported ? reported + "，" + info.text : info.text}>
        {reported && info.locked ? "上次已锁" : info.text}
      </Text>
    </HStack>
  )
}

// 先按桌面组件的逻辑宽度布局，再整体等比缩放。避免窄屏的列表内边距挤压车图和车况文字。
export function WidgetForeground({ variant, width, height, snapshot, car, carContent, logo, logoContent, kind, settings, theme }: {
  variant: WallpaperVariant
  width: number
  height: number
  snapshot: VehicleSnapshot
  car: UIImage | null
  carContent?: VirtualNode
  logo?: UIImage | null
  logoContent?: VirtualNode
  kind: WallpaperKind
  settings: CompanionSettings
  theme?: Pick<DashboardOptions, "renderer" | "holiday" | "showGreeting" | "themedLetters" | "appearance">
}) {
  // GeometryReader 首次布局可能尚未取得尺寸，避免向原生视图传入无效的缩放比例。
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const style = dashboardStyle({ settings, kind, appearance: widgetAppearance(settings), ...theme })
  const boardWidth = variant === "small" ? 158 : 338
  const scale = width / boardWidth
  const boardHeight = height / scale
  return (
    <ZStack frame={{ width, height }} clipped allowsHitTesting={false}>
      <ZStack frame={{ width: boardWidth, height: boardHeight }} scaleEffect={scale}>
        {variant === "small" ? (
          <SmallWidget style={style} snapshot={snapshot} car={car} carContent={carContent} logo={logo} logoContent={logoContent} />
        ) : (
          <MediumWidget style={style} snapshot={snapshot} car={car} carContent={carContent} logo={logo} logoContent={logoContent}
            privacy={settings.privacyMode} infoHeight={Math.max(104, boardHeight - 20)} />
        )}
      </ZStack>
    </ZStack>
  )
}

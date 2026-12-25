import type { ImageQuality } from "./domain"
// 相册裁切与外观列表使用相同的尺寸和桌面前景。只读最近一次车况，拖动时不发请求、不生成位图。
import {
  GeometryReader, HStack, Image, Picker, Rectangle, Text, VStack, ZStack, useMemo, useState,
} from "scripting"
import type { CompanionSettings, VehicleSnapshot } from "./domain"
import type { WallpaperVariant } from "./assets"
import { CROP_RATIO, placement, type Crop, type CropTarget } from "./crop-geometry"
import { wallpaperGradient } from "./wallpaper"
import { widgetImageQuality } from "./storage"
import { holidayWallpaper } from "./holiday-art"
import { letteringPath } from "./holiday-lettering"
import { HOLIDAYS } from "./holiday-themes"
import type { HolidayId } from "./holiday-calendar"
import { WidgetForeground } from "./widget-dashboard"

export type PreviewData = {
  snapshot: VehicleSnapshot
  settings: CompanionSettings
  car: UIImage | null
  logo: UIImage | null
  photos: Record<WallpaperVariant, UIImage | null>
  activeTheme?: string
  activeHoliday: HolidayId | null
  showGreeting: boolean
}

export type Layer = { source: UIImage; target: CropTarget; crop: Crop }

// 这层刻意不加底色和圆角。保存车图的透明边距时也使用相同的视图。
export function CroppedLayer({ source, target, crop, width }: Layer & { width: number }) {
  const layout = placement(source, target, crop, width)
  return (
    <ZStack frame={layout.frame} clipped>
      <Image image={source} renderingMode="original" resizable scaleToFit
        frame={layout.shown} offset={layout.offset} />
    </ZStack>
  )
}

function DraftLayer({ layer }: { layer: Layer }) {
  return (
    <GeometryReader>
      {({ size }) => {
        const width = Math.min(size.width, size.height * CROP_RATIO[layer.target])
        return (
          <ZStack frame={size} clipped>
            {width > 0 ? <CroppedLayer {...layer} width={width} /> : null}
          </ZStack>
        )
      }}
    </GeometryReader>
  )
}

// 编辑车图和车标时按当前主题合成。编辑背景时始终露出待选的日常背景。
function previewTheme(id: HolidayId | null, variant: WallpaperVariant, light: boolean, showGreeting: boolean, simple = false, quality: ImageQuality = "compact") {
  if (!id) return
  if (simple) {
    const palette = HOLIDAYS[id]
    return { photo: null, holiday: id, showGreeting, renderer: "simple" as const,
      appearance: light ? "light" as const : "dark" as const,
      gradient: light ? wallpaperGradient(palette.dayBase, palette.dayGlow) : wallpaperGradient(palette.base, palette.glow) }
  }
  const photo = holidayWallpaper(id, variant === "small", light, quality)
  if (!photo) return
  let letters: string | null = null
  if (variant === "wide" && showGreeting) {
    try { letters = letteringPath(id, light, quality === "original") } catch {}
  }
  return {
    photo, holiday: id, showGreeting,
    appearance: light ? "light" as const : "dark" as const,
    themedLetters: () => letters,
  }
}

export function DashboardPreview({ data, variant, width, layer, dim, hideInfo, theme }: {
  theme?: ReturnType<typeof previewTheme>
  data: PreviewData; variant: WallpaperVariant; width: number; layer?: Layer; dim?: number; hideInfo?: boolean
}) {
  const { settings, snapshot, car, logo } = data
  const height = width / CROP_RATIO[variant]
  const photo = theme ? theme.photo : (settings.wallpaperKind === "photo" ? data.photos[variant] : null)
  const editingPhoto = layer?.target === variant
  const kind = editingPhoto || photo ? "photo" : settings.wallpaperKind === "color" ? "color" : "none"
  const shade = theme ? 0 : Math.max(0, Math.min(0.85, dim ?? settings.wallpaperDim ?? 0.35))
  const bg = settings.alwaysDarkBackground ? "#111827" : { light: "#F6F8FC", dark: "#111827" }
  return (
    <ZStack frame={{ width, height }} clipped allowsHitTesting={false}
      clipShape={{ type: "rect", cornerRadius: Math.min(width, height) * 0.153, style: "continuous" }}>
      <Rectangle fill={theme?.gradient ?? (kind === "color" ? wallpaperGradient(settings.wallpaperColorTop, settings.wallpaperColorBottom) : bg)}
        frame={{ width, height }} />
      {editingPhoto ? <CroppedLayer {...layer} width={width} /> : photo ? (
        <Image image={photo} resizable scaleToFill frame={{ width, height }} clipped />
      ) : null}
      {kind === "photo" ? <Rectangle fill={`rgba(0,0,0,${shade})` as any} frame={{ width, height }} /> : null}
      {!hideInfo ? (
        <WidgetForeground variant={variant} width={width} height={height} snapshot={snapshot}
          car={car} logo={logo} settings={settings} kind={kind} theme={theme}
          carContent={layer?.target === "car" ? <DraftLayer layer={layer} /> : undefined}
          logoContent={layer?.target === "logo" ? <DraftLayer layer={layer} /> : undefined} />
      ) : null}
    </ZStack>
  )
}

export function SizePicker({ value, onChange }: { value: WallpaperVariant; onChange: (v: WallpaperVariant) => void }) {
  return (
    <Picker value={value} onChanged={(v: string) => onChange(v === "wide" ? "wide" : "small")}
      pickerStyle="segmented" label={<Text>预览尺寸</Text>} labelsHidden>
      <Text tag="small">小号</Text>
      <Text tag="wide">中号 / 大号上半部</Text>
    </Picker>
  )
}

export function DimPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <Picker title="图片压暗" systemImage="circle.lefthalf.filled" pickerStyle="menu"
      value={String(value)} onChanged={(v: string) => onChange(Number(v))}>
      <Text tag="0">不压暗</Text>
      <Text tag="0.2">轻微</Text>
      <Text tag="0.35">标准</Text>
      <Text tag="0.55">较重</Text>
      <Text tag="0.75">很重</Text>
    </Picker>
  )
}

export function ThemeTip({ title }: { title?: string }) {
  return title ? (
    <Text font="caption" foregroundStyle="secondaryLabel">
      {`这里预览日常外观。桌面正使用「${title}」，关闭节假日主题即可显示自定义背景。`}
    </Text>
  ) : null
}

// 列表的实际宽度可能小于屏幕宽度，例如分屏或大文字模式。
export function PreviewRow({ data, layer }: { data: PreviewData; layer?: Layer }) {
  const [variant, setVariant] = useState<WallpaperVariant>("wide")
  const holiday = layer ? data.activeHoliday : null
  const light = !data.settings.alwaysDarkBackground && Device.colorScheme !== "dark"
  const quality = widgetImageQuality(data.settings)
  const theme = useMemo(() => previewTheme(holiday, variant, light, data.showGreeting, data.settings.holidaySimple, quality),
    [holiday, variant, light, data.showGreeting, data.settings.holidaySimple, quality])
  const maxWidth = variant === "small" ? 180 : 350
  return (
    <VStack spacing={10} frame={{ maxWidth: Infinity }}>
      <SizePicker value={variant} onChange={setVariant} />
      <GeometryReader frame={{ height: maxWidth / CROP_RATIO[variant] }}>
        {({ size }) => (
          <HStack frame={size}>
            {size.width > 0 ? <DashboardPreview data={data} variant={variant}
              width={Math.min(maxWidth, size.width)} layer={layer} theme={theme} /> : null}
          </HStack>
        )}
      </GeometryReader>
      {!theme ? <ThemeTip title={data.activeTheme} /> : null}
    </VStack>
  )
}

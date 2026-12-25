// 自定义外观：车辆名称、车辆图片、组件背景（图片 / 系统颜色渐变）
// 从「设置」进入，和「连接与会话管理」同级。
import { prepareWidgetImages } from "./widget-images"
import {
  Button,
  ColorPicker,
  HStack,
  Image,
  List,
  NavigationLink,
  Picker,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  Widget,
  useMemo,
  useRef,
  useState,
} from "scripting"
import {
  downloadCustomCarImage,
  hasWallpaperSource,
  loadCustomCarImage,
  loadCustomLogo,
  loadVehicleSource,
  restoreBrandLogo,
  saveCarPreference,
  type VehicleAsset,
  loadCustomWallpaper,
  loadWallpaperSource,
  pickCarImageFromLibrary,
  pickWallpaperSource,
  removeCustomWallpaper,
} from "./assets"
import {
  DEFAULT_GRADIENT_BOTTOM,
  DEFAULT_GRADIENT_TOP,
  colorToHex,
  resolveWallpaperKind,
} from "./wallpaper"
import { customCarImageConfig, customDisplayNameFor, loadSettings, loadSnapshot, saveSettings, widgetImageQuality } from "./storage"
import { formatSyncTime } from "./formatters"
import { WidgetPreviewPage } from "./widget-preview-page"
import { CropSheet, type EditRequest } from "./wallpaper-crop-sheet"
import { DimPicker, PreviewRow, type PreviewData } from "./appearance-preview"
import { BrandLogo } from "./brand-logo"
import { cachedOfficialImage } from "./official-image"
import { notifyCarImageChanged } from "./appearance-events"
import type { CompanionSettings, WallpaperKind } from "./domain"
import { fixedGreeting, getHoliday } from "./holiday-calendar"
import { requestReload, traceFailure } from "./widget-sync"
import { prepareToday } from "./holiday-window"
import { savedSchedules } from "./holiday-sync"
import { DEFAULT_FIXED_THEME, HOLIDAY_NAMES, HOLIDAY_IDS, holidayLabel, holidayMode, isHolidayId } from "./holiday-themes"

const ACCENT = "#166DFF"

type CarSource = "official" | "library" | "url"

function savedCarSource(image: UIImage | null, url: string): CarSource {
  return !image ? "official" : url ? "url" : "library"
}

type AppearanceSettings = Pick<CompanionSettings,
  "alwaysDarkBackground" | "holidayThemesEnabled" | "holidayThemesAutomatic" | "fixedHolidayTheme" | "holidaySimple" | "imageQuality">

// 首页调色盘和设置指向同一页。只写入本次改动，返回时重新读取共享设置。
function useWidgetAppearanceSettings(initial: AppearanceSettings, notify: () => void) {
  const [appearance, setAppearance] = useState<AppearanceSettings>(initial)
  const syncAppearance = () => setAppearance(loadSettings())
  const persist = (patch: Partial<AppearanceSettings>) => {
    const saved = saveSettings({ ...loadSettings(), ...patch })
    if (holidayMode(saved) === "auto") prepareToday()
    setAppearance(saved)
    notify()
  }
  const setAutomatic = (value: boolean) => {
    const patch: Partial<AppearanceSettings> = { holidayThemesAutomatic: value }
    // 只在首次进入手动模式时选定一套主题，之后切换模式都沿用上次的选择。
    if (!value && !isHolidayId(loadSettings().fixedHolidayTheme)) {
      const now = new Date()
      patch.fixedHolidayTheme = getHoliday(now, savedSchedules(now.getFullYear())) ?? DEFAULT_FIXED_THEME
    }
    persist(patch)
  }
  return { appearance, persist, setAutomatic, syncAppearance }
}

export function CustomizePage() {
  const settings0 = loadSettings()
  const previewDestination = useMemo(() => <WidgetPreviewPage />, [])
  // 色盘拖动和文字输入在本页立即更新，合并短时间内反复交给系统的重绘请求。
  const pendingReload = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushReload = () => {
    if (pendingReload.current == null) return
    clearTimeout(pendingReload.current)
    pendingReload.current = null
    try { requestReload("appearance") } catch (error) { traceFailure("appearance", error) }
  }
  const scheduleReload = () => {
    if (pendingReload.current != null) clearTimeout(pendingReload.current)
    pendingReload.current = setTimeout(flushReload, 550)
  }

  const { appearance, persist, setAutomatic, syncAppearance } = useWidgetAppearanceSettings(settings0, scheduleReload)
  const theme = holidayMode(appearance)
  const themeHint = theme === null
    ? "当前使用日常外观。开启后可按日期自动切换，也可以固定一套主题。"
    : theme === "auto"
      ? `假期前 3 天开始换装，平安夜、圣诞节、除夕和初一分别换新画面。关闭自动后，可从 ${HOLIDAY_IDS.length} 款中任选一款。`
      : `全年使用「${HOLIDAY_NAMES[theme].title}」，仅在${theme === "firstday" ? "初一至春节假期结束" : HOLIDAY_NAMES[theme].name + "期间"}显示祝福语。`

  // ---------- 无胎压占位文案 ----------
  const [noTiresLine1, setNoTiresLine1] = useState(settings0.noTiresLine1 ?? "")
  const [noTiresLine2, setNoTiresLine2] = useState(settings0.noTiresLine2 ?? "")
  const persistNoTiresLine1 = (value: string) => {
    setNoTiresLine1(value)
    saveSettings({ ...loadSettings(), noTiresLine1: value })
    scheduleReload()
  }
  const persistNoTiresLine2 = (value: string) => {
    setNoTiresLine2(value)
    saveSettings({ ...loadSettings(), noTiresLine2: value })
    scheduleReload()
  }

  // ---------- 当前车辆（按 VIN 分别保存自定义名称/车辆图）----------
  const snapshot = loadSnapshot()
  const currentVin = (snapshot.vin ?? "").trim()
  const vinKey = currentVin.toUpperCase()

  // ---------- 车辆名称 ----------
  const [displayName, setDisplayName] = useState(() => customDisplayNameFor(currentVin || undefined))
  const persistDisplayName = (value: string) => {
    setDisplayName(value)
    const s = loadSettings()
    if (vinKey) saveSettings({ ...s, customDisplayNames: { ...(s.customDisplayNames ?? {}), [vinKey]: value } })
    else saveSettings({ ...s, customDisplayName: value })
    scheduleReload()
  }
  // 是否显示车牌（默认开启）
  const [showPlate, setShowPlate] = useState(settings0.showPlate !== false)
  const persistShowPlate = (value: boolean) => {
    setShowPlate(value)
    saveSettings({ ...loadSettings(), showPlate: value })
    Widget.reloadAll()
  }

  // ---------- 图片草稿和本地预览 ----------
  const vin = currentVin || undefined
  const carCfg0 = customCarImageConfig(vin)
  const [revision, setRevision] = useState(0)
  const [carUrl, setCarUrl] = useState(carCfg0.url)
  const [carBusy, setCarBusy] = useState(false)
  const [carMessage, setCarMessage] = useState("")
  const [logoMessage, setLogoMessage] = useState("")
  const [wallpaperMessage, setWallpaperMessage] = useState("")
  const [draft, setDraft] = useState<EditRequest | null>(null)
  const [cropToken, setCropToken] = useState(0)
  const activeDraft = useRef<EditRequest | null>(null)
  const carPreview = useMemo(() => loadCustomCarImage(vin), [vinKey, revision])
  const logo = useMemo(() => loadCustomLogo(vin), [vinKey, revision])
  const car = useMemo(() => carPreview ?? cachedOfficialImage(vin), [vinKey, revision, carPreview])
  const [carSource, setCarSource] = useState<CarSource>(() => savedCarSource(carPreview, carCfg0.url))
  const [wallpaperKind, setWallpaperKind] = useState<WallpaperKind>(() => resolveWallpaperKind(settings0))
  const [wallpaperDim, setWallpaperDim] = useState(settings0.wallpaperDim ?? 0.35)
  const [gradientTop, setGradientTop] = useState(settings0.wallpaperColorTop ?? DEFAULT_GRADIENT_TOP)
  const [gradientBottom, setGradientBottom] = useState(settings0.wallpaperColorBottom ?? DEFAULT_GRADIENT_BOTTOM)
  const photos = useMemo(() => wallpaperKind === "photo" ? {
    small: loadCustomWallpaper("small"), wide: loadCustomWallpaper("wide"),
  } : { small: null, wide: null }, [revision, wallpaperKind])
  const today = new Date()
  const schedules = theme ? savedSchedules(today.getFullYear()) : undefined
  const activeHoliday = theme === "auto" ? getHoliday(today, schedules) : theme
  const preview: PreviewData = {
    snapshot, car, logo, photos, activeHoliday,
    showGreeting: theme && theme !== "auto" ? fixedGreeting(theme, today, schedules).visible : !!activeHoliday,
    settings: { ...settings0, wallpaperKind, wallpaperDim, wallpaperColorTop: gradientTop, wallpaperColorBottom: gradientBottom },
    activeTheme: activeHoliday ? HOLIDAY_NAMES[activeHoliday].title : undefined,
  }
  const syncAppearancePage = () => {
    if (carBusy || activeDraft.current) return
    syncAppearance()
    const config = loadSettings()
    const activeVin = loadSnapshot().vin
    const url = customCarImageConfig(activeVin).url
    setRevision(n => n + 1)
    setCarSource(savedCarSource(loadCustomCarImage(activeVin), url))
    setCarUrl(url)
    setCarMessage("")
    setLogoMessage("")
    setWallpaperMessage("")
    setDisplayName(customDisplayNameFor(activeVin))
    setNoTiresLine1(config.noTiresLine1 ?? "")
    setNoTiresLine2(config.noTiresLine2 ?? "")
    setShowPlate(config.showPlate !== false)
    setWallpaperKind(resolveWallpaperKind(config))
    setWallpaperDim(config.wallpaperDim ?? 0.35)
    setGradientTop(config.wallpaperColorTop ?? DEFAULT_GRADIENT_TOP)
    setGradientBottom(config.wallpaperColorBottom ?? DEFAULT_GRADIENT_BOTTOM)
  }
  const openCrop = (request: EditRequest) => {
    if (!(request.source.width > 0 && request.source.height > 0)) throw new Error("IMAGE_SIZE")
    activeDraft.current = request
    setDraft(request)
    setCropToken(token => token + 1)
  }
  const closeCrop = () => {
    activeDraft.current = null
    setDraft(null)
  }
  const cancelCrop = () => {
    if (!draft || activeDraft.current !== draft) return
    if (draft?.kind === "car") {
      setCarSource(savedCarSource(carPreview, carCfg0.url))
      setCarUrl(carCfg0.url)
      setCarMessage("")
    }
    closeCrop()
  }
  const refreshAsset = (kind: EditRequest["kind"], changedVin?: string) => {
    setRevision(n => n + 1)
    if (kind !== "wallpaper") notifyCarImageChanged(changedVin)
    Widget.reloadAll()
  }
  const applied = (kind: EditRequest["kind"], changedVin?: string) => {
    if (kind === "wallpaper") {
      setWallpaperDim(loadSettings().wallpaperDim ?? 0.35)
      setWallpaperKind("photo")
      setWallpaperMessage("已保存小号和中大号两种背景。")
    } else if (kind === "car") {
      const url = draft?.url ?? ""
      setCarUrl(url)
      setCarSource(url ? "url" : "library")
      setCarMessage("车况页和桌面组件已使用这张图片。")
    } else {
      setLogoMessage("已为当前车辆更换标志。")
    }
    closeCrop()
    refreshAsset(kind, changedVin)
  }
  const messageFor = (kind: EditRequest["kind"]) =>
    kind === "logo" ? setLogoMessage : kind === "car" ? setCarMessage : setWallpaperMessage

  const chooseImage = async (kind: EditRequest["kind"], fromUrl = false) => {
    if (carBusy || activeDraft.current) return
    const showMessage = messageFor(kind)
    const url = fromUrl ? carUrl.trim() : ""
    setCarBusy(true)
    showMessage(fromUrl ? "正在下载图片…" : "")
    try {
      const source = fromUrl ? await downloadCustomCarImage(url)
        : kind === "wallpaper" ? await pickWallpaperSource() : await pickCarImageFromLibrary()
      if (!source) {
        if (kind === "car") {
          setCarSource(savedCarSource(carPreview, carCfg0.url))
          setCarUrl(carCfg0.url)
        }
        return
      }
      showMessage("")
      openCrop({ kind, source, vin, url })
    } catch (error) {
      showMessage(error instanceof Error && error.message === "URL_INVALID"
        ? "请填写以 http:// 或 https:// 开头的图片链接。"
        : fromUrl ? "下载失败，请确认链接可以直接打开图片。" : "无法读取这张照片，请重新选择。")
    } finally {
      setCarBusy(false)
    }
  }
  const recropVehicle = (kind: VehicleAsset) => {
    const original = loadVehicleSource(kind, vin)
    // 旧版图没有独立源文件，第一次调整时将当前图片当成源图保留。
    const source = original ?? (kind === "logo" ? logo : carPreview)
    if (!source) return messageFor(kind)("没有可用的原图，请重新选择。")
    const crops = kind === "car" ? settings0.customCarCrops : settings0.customLogoCrops
    openCrop({ kind, source, vin, url: kind === "car" ? carCfg0.url : undefined,
      reusingSource: !!original, saved: original ? crops?.[vinKey || "demo"] : undefined })
  }
  const changeCarSource = (value: string) => {
    if (carBusy || (value !== "official" && value !== "library" && value !== "url")) return
    setCarMessage("")
    if (value === "official") {
      try {
        saveCarPreference(vin, "")
        prepareWidgetImages(vin)
        setCarUrl("")
        setCarMessage("已切回官方车图。")
        refreshAsset("car", vin)
      } catch {
        setCarMessage("恢复失败，请重试。")
        return
      }
    }
    setCarSource(value)
  }
  const restoreLogo = () => {
    try {
      restoreBrandLogo(vin)
      refreshAsset("logo", vin)
      setLogoMessage("已恢复默认品牌标志。")
    } catch { setLogoMessage("恢复失败，请重试。") }
  }
  const recropWallpaper = () => {
    const source = loadWallpaperSource()
    if (!source) return setWallpaperMessage("没有可用的原图，请重新选择。")
    openCrop({ kind: "wallpaper", source, reusingSource: true, backgrounds: settings0.wallpaperCrops })
  }
  const persistWallpaperKind = (value: WallpaperKind) => {
    setWallpaperMessage("")
    if (value === "photo" && !loadCustomWallpaper("wide")) {
      // 第一次选图前保留当前背景，取消后不改变用户的渐变或默认外观。
      void chooseImage("wallpaper")
      return
    }
    setWallpaperKind(value)
    saveSettings({ ...loadSettings(), wallpaperKind: value })
    Widget.reloadAll()
  }
  const persistWallpaperDim = (value: number) => {
    setWallpaperDim(value)
    saveSettings({ ...loadSettings(), wallpaperDim: value })
    Widget.reloadAll()
  }
  const persistGradient = (top: string, bottom: string) => {
    setGradientTop(top)
    setGradientBottom(bottom)
    saveSettings({
      ...loadSettings(),
      wallpaperKind: "color",
      wallpaperColorTop: top,
      wallpaperColorBottom: bottom,
    })
    scheduleReload()
  }
  const clearWallpaper = () => {
    removeCustomWallpaper()
    setRevision(n => n + 1)
    setWallpaperKind("none")
    saveSettings({ ...loadSettings(), wallpaperKind: "none", wallpaperCrops: undefined })
    setWallpaperMessage("已恢复默认背景")
    Widget.reloadAll()
  }

  return (
    <List
      navigationTitle="自定义外观"
      onAppear={syncAppearancePage}
      navigationBarTitleDisplayMode="inline"
      onDisappear={flushReload}
      sheet={draft ? {
        isPresented: true,
        onChanged: visible => { if (!visible) cancelCrop() },
        content: <CropSheet key={cropToken} request={draft} data={preview} onCancel={cancelCrop} onSaved={applied} />,
      } : undefined}
    >
      <Section
        header={<Text font="headline">组件外观</Text>}
        footer={<Text font="caption">{themeHint}清晰度同时调整车图和背景。「原画」保留更多细节，占用内存也更多。遇到白屏可切回「轻量」。</Text>}
      >
        <Toggle title="启用节假日主题" value={theme !== null}
          onChanged={(value: boolean) => persist({ holidayThemesEnabled: value })} />
        {theme !== null ? (
          <Toggle title="自动启用主题" value={theme === "auto"} onChanged={setAutomatic} />
        ) : null}
        {theme !== null && theme !== "auto" ? (
          <Picker title="选择主题" pickerStyle="menu" value={theme}
            onChanged={(value: string) => { if (isHolidayId(value)) persist({ fixedHolidayTheme: value }) }}>
            {HOLIDAY_IDS.map(id => (
              <Text key={id} tag={id}>{holidayLabel(id)}</Text>
            ))}
          </Picker>
        ) : null}
        {theme !== null ? (
          <Toggle title="简洁节日模式" value={appearance.holidaySimple === true}
            onChanged={(value: boolean) => persist({ holidaySimple: value })} />
        ) : null}
        <Picker title="图片清晰度" pickerStyle="menu" value={widgetImageQuality(appearance)}
          onChanged={(value: string) => {
            if (value !== "compact" && value !== "clear" && value !== "original") return
            const imageQuality = value
            persist({ imageQuality })
            prepareWidgetImages(vin, true, imageQuality)
          }}>
          <Text tag="compact">轻量</Text>
          <Text tag="clear">清晰</Text>
          <Text tag="original">原画</Text>
        </Picker>
        <Toggle title="浅色模式下也显示深色背景" value={appearance.alwaysDarkBackground === true}
          onChanged={(value: boolean) => persist({ alwaysDarkBackground: value })} />
      </Section>

      <Section
        header={<Text font="headline">车辆名称</Text>}
        footer={<Text font="caption">名称用于车况页、桌面组件和锁屏矩形组件，留空显示官方名称。锁屏不显示车牌或地址。</Text>}
      >
        <TextField
          title="显示名称"
          prompt={loadSettings().customDisplayName ? "留空恢复官方名称" : "如：小黑 / 家里那台"}
          value={displayName}
          onChanged={persistDisplayName}
        />
        <Toggle title="显示车牌" value={showPlate} onChanged={persistShowPlate} />
      </Section>

      <Section
        header={<Text font="headline">车辆图片</Text>}
        footer={
          <Text font="caption">
            选择「官方车图（默认）」即可恢复原图。相册或网络图片保存后生效，只用于当前车辆。
          </Text>
        }
      >
        <Picker
          value={carSource}
          onChanged={changeCarSource}
          disabled={carBusy}
          pickerStyle="menu"
          title="图片来源"
          systemImage="photo.fill"
        >
          <Text tag="official">官方车图（默认）</Text>
          <Text tag="library">相册</Text>
          <Text tag="url">网络链接</Text>
        </Picker>
        {carPreview ? (
          <HStack spacing={10}>
            <Image image={carPreview} resizable scaleToFit frame={{ width: 86, height: 54 }} />
            <VStack alignment="leading" spacing={2}>
              <Text font="subheadline">当前使用自定义车辆图</Text>
              <Text font="caption" foregroundStyle="secondaryLabel">
                {carCfg0.updatedAt
                  ? `已保存到本机 · ${formatSyncTime(carCfg0.updatedAt)}`
                  : "已保存到本机"}
              </Text>
            </VStack>
          </HStack>
        ) : null}
        {carSource === "library" ? (
          <Button
            title="从相册选择"
            systemImage="photo.on.rectangle"
            action={() => { void chooseImage("car") }}
            disabled={carBusy}
            foregroundStyle={ACCENT}
          />
        ) : null}
        {carSource === "url" ? (
          <TextField title="图片链接" prompt="https://…（PNG / JPG）" value={carUrl} onChanged={setCarUrl} />
        ) : null}
        {carSource === "url" ? (
          <Button
            title={carBusy ? "正在下载…" : "下载并预览"}
            systemImage="arrow.down.circle"
            action={() => { void chooseImage("car", true) }}
            disabled={carBusy}
            foregroundStyle={ACCENT}
          />
        ) : null}
        {carPreview ? (
          <Button title="重新裁切车辆图片" systemImage="crop" disabled={carBusy} action={() => recropVehicle("car")} />
        ) : null}
        {carMessage ? <Text font="caption" foregroundStyle="secondaryLabel">{carMessage}</Text> : null}
      </Section>

      <Section header={<Text font="headline">车辆 Logo</Text>}
        footer={<Text font="caption">只更换当前车辆在首页和桌面组件上的标志。建议选择透明背景的 PNG 图片。</Text>}>
        <HStack spacing={12}>
          <BrandLogo size={36} brand={snapshot.identity.brand} custom={logo} onDark="system" />
          <Text>{logo ? "自定义 Logo" : "默认品牌标志"}</Text>
        </HStack>
        <Button title={logo ? "更换标志" : "从相册选择标志"} systemImage="photo.on.rectangle"
          disabled={carBusy} action={() => { void chooseImage("logo") }} />
        {logo ? <Button title="重新裁切标志" systemImage="crop" disabled={carBusy} action={() => recropVehicle("logo")} /> : null}
        {logo ? <Button title="恢复默认标志" systemImage="arrow.counterclockwise" disabled={carBusy} action={restoreLogo} /> : null}
        {logoMessage ? <Text font="caption" foregroundStyle="secondaryLabel">{logoMessage}</Text> : null}
      </Section>

      <Section
        header={<Text font="headline">组件背景</Text>}
        footer={
          <Text font="caption">
            桌面组件可用相册图片或双色渐变背景，文字颜色随背景深浅调整。锁屏沿用手机壁纸。
          </Text>
        }
      >
        <Picker
          value={wallpaperKind}
          disabled={carBusy}
          onChanged={(value: string) => persistWallpaperKind(value as WallpaperKind)}
          pickerStyle="menu"
          title="背景类型"
          systemImage="paintpalette.fill"
        >
          <Text tag="none">无（默认背景）</Text>
          <Text tag="photo">相册图片</Text>
          <Text tag="color">系统颜色（上下渐变）</Text>
        </Picker>
        {wallpaperKind === "photo" ? (
          <Button title={photos.wide ? "重新选择图片" : "从相册选择"} systemImage="photo.on.rectangle"
            disabled={carBusy} action={() => { void chooseImage("wallpaper") }} foregroundStyle={ACCENT} />
        ) : null}
        {wallpaperKind === "photo" && hasWallpaperSource() ? (
          <Button title="重新裁切当前图片" systemImage="crop" disabled={carBusy} action={recropWallpaper} foregroundStyle={ACCENT} />
        ) : null}
        {wallpaperKind === "photo" ? <DimPicker value={wallpaperDim} onChange={persistWallpaperDim} /> : null}
        {wallpaperKind !== "none" ? <PreviewRow data={preview} /> : null}
        {wallpaperMessage ? <Text font="caption" foregroundStyle="secondaryLabel">{wallpaperMessage}</Text> : null}
      </Section>

      {wallpaperKind === "color" ? (
        <Section
          header={<Text font="headline">渐变颜色</Text>}
          footer={<Text font="caption">点右侧色块选色，上方预览会同步变化。</Text>}
        >
          <ColorPicker
            title="顶部颜色"
            value={gradientTop as any}
            supportsOpacity={false}
            onChanged={(value) => {
              const hex = colorToHex(value)
              const next = hex || (typeof value === "string" ? value : "")
              if (next) persistGradient(next, gradientBottom)
            }}
          />
          <ColorPicker
            title="底部颜色"
            value={gradientBottom as any}
            supportsOpacity={false}
            onChanged={(value) => {
              const hex = colorToHex(value)
              const next = hex || (typeof value === "string" ? value : "")
              if (next) persistGradient(gradientTop, next)
            }}
          />
        </Section>
      ) : null}

      {wallpaperKind !== "none" ? (
        <Section>
          <Button
            title="恢复默认背景"
            systemImage="trash"
            action={clearWallpaper}
            foregroundStyle="#FF453A"
          />
        </Section>
      ) : null}

      <Section
        header={<Text font="headline">无胎压数据时显示</Text>}
        footer={<Text font="caption">部分车辆（如无胎压传感器的车型）不会返回四轮胎压数据，组件会空出两行。在此填入自定义文案，分别显示在组件胎压区域的两行占位处；留空则不显示占位。</Text>}
      >
        <TextField title="第一行" prompt="如：暂无胎压数据" value={noTiresLine1} onChanged={persistNoTiresLine1} />
        <TextField title="第二行" prompt="如：请检查车辆配置" value={noTiresLine2} onChanged={persistNoTiresLine2} />
      </Section>

      <Section
        header={<Text font="headline">预览</Text>}
        footer={<Text font="caption">可以试看不同尺寸的桌面组件和圆形、矩形、单行三种锁屏组件。</Text>}
      >
        <NavigationLink destination={previewDestination}>
          <HStack>
            <Image systemName="square.grid.2x2.fill" foregroundStyle="#AF52DE" />
            <Text>组件预览</Text>
            <Spacer />
            <Text font="caption" foregroundStyle="secondaryLabel">桌面 / 锁屏</Text>
          </HStack>
        </NavigationLink>
      </Section>
    </List>
  )
}

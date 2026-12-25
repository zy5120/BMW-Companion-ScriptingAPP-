// 车图、车标和背景共用一套取景手势。只有按下保存才生成成品，原图不会被反复裁切。
import {
  Button, DragGesture, HStack, Image, ImageRenderer, MagnifyGesture, ScrollView,
  Slider, Spacer, Text, VStack, ZStack, useRef, useState,
} from "scripting"
import {
  saveVehicleCrop, saveWallpaperCrops, type VehicleAsset, type WallpaperVariant,
} from "./assets"
import {
  CENTER, CROP_RATIO, MAX_ZOOM, cropRect, fitZoom, initialCrop, limitCrop, minZoom, zoomCrop,
  type Crop, type CropTarget,
} from "./crop-geometry"
import {
  CroppedLayer, DashboardPreview, DimPicker, PreviewRow, SizePicker, ThemeTip,
  type Layer, type PreviewData,
} from "./appearance-preview"
import { loadSnapshot } from "./storage"

export type EditRequest = {
  kind: VehicleAsset | "wallpaper"
  vin?: string
  source: UIImage
  url?: string
  reusingSource?: boolean
  saved?: Crop
  backgrounds?: { small: Crop; wide: Crop }
}

// 缩到小于画框时用透明画布，避免裁掉车头、车尾或横版车标。组件不导入这段代码。
async function exportAsset(source: UIImage, kind: VehicleAsset, crop: Crop): Promise<UIImage> {
  if (crop.zoom >= 1) {
    const result = source.croppedTo(cropRect(source, kind, crop))
    if (result) return result
  }
  const width = kind === "logo" ? 192 : 946
  return ImageRenderer.toUIImage(<CroppedLayer source={source} target={kind} crop={crop} width={width} />,
    { opaque: false, scale: 1 })
}

function CropStage({ layer, width, children, onEdit }: {
  layer: Layer
  width: number
  children: import("scripting").VirtualNode
  onEdit: (value: Crop) => void
}) {
  const { source, target, crop } = layer
  const height = width / CROP_RATIO[target]
  const drag = useRef({ x: 0, y: 0 })
  const pinch = useRef(1)
  // 同时捏合和平移时，各手势只累加本次增量，不重放另一手势的旧坐标。
  const current = useRef(crop)
  current.current = crop
  const update = (next: Crop) => {
    current.current = next
    onEdit(next)
  }
  const pan = ({ translation }: { translation: { width: number; height: number } }) => {
    const prev = current.current
    const x = prev.x + (translation.width - drag.current.x) / width
    const y = prev.y + (translation.height - drag.current.y) / height
    drag.current = { x: translation.width, y: translation.height }
    update(limitCrop(source, target, { zoom: prev.zoom, x, y }))
  }
  const magnify = ({ magnification, startAnchor }: { magnification: number; startAnchor: { x: number; y: number } }) => {
    if (!(magnification > 0)) return
    const prev = current.current
    update(zoomCrop(source, target, prev, prev.zoom * magnification / pinch.current, startAnchor))
    pinch.current = magnification
  }
  return (
    <ZStack frame={{ width, height }} contentShape="rect" clipped
      highPriorityGesture={DragGesture({ minDistance: 2 }).onChanged(pan).onEnded(e => {
        pan(e)
        drag.current = { x: 0, y: 0 }
      })}
      simultaneousGesture={typeof MagnifyGesture === "function" ? MagnifyGesture().onChanged(magnify).onEnded(e => {
        magnify(e)
        pinch.current = 1
      }) : undefined}>
      {children}
    </ZStack>
  )
}

export function CropSheet({ request, data, onCancel, onSaved }: {
  request: EditRequest
  data: PreviewData
  onCancel: () => void
  onSaved: (kind: EditRequest["kind"], vin?: string) => void
}) {
  const { source, kind, vin, saved, backgrounds, reusingSource } = request
  const wall = kind === "wallpaper"
  const [variant, setVariant] = useState<WallpaperVariant>("wide")
  const target: CropTarget = wall ? variant : kind
  const [crops, setCrops] = useState(() => ({
    small: limitCrop(source, "small", backgrounds?.small ?? CENTER),
    wide: limitCrop(source, "wide", backgrounds?.wide ?? CENTER),
    car: limitCrop(source, "car", saved ?? initialCrop(source, "car")),
    logo: limitCrop(source, "logo", saved ?? initialCrop(source, "logo")),
  }))
  const [dim, setDim] = useState(data.settings.wallpaperDim ?? 0.35)
  const [hideInfo, setHideInfo] = useState(false)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState("")
  const crop = crops[target]
  const edit = (next: Crop) => setCrops(prev => ({ ...prev, [target]: next }))
  const layer = { source, target, crop }
  const screen = Device.screen
  const width = Math.min(screen.width - 40, target === "logo" ? 184 : target === "small" ? 272 : 364)
  const height = width / CROP_RATIO[target]
  const save = async () => {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError("")
    try {
      if (wall) {
        const small = source.croppedTo(cropRect(source, "small", crops.small))
        const wide = source.croppedTo(cropRect(source, "wide", crops.wide))
        if (!small || !wide) throw new Error("CROP_FAILED")
        saveWallpaperCrops(source, small, wide, { small: crops.small, wide: crops.wide }, dim, reusingSource)
      } else {
        const image = await exportAsset(source, kind, crop)
        if (!image) throw new Error("CROP_FAILED")
        if ((loadSnapshot().vin ?? "").trim().toUpperCase() !== (vin ?? "").trim().toUpperCase()) {
          throw new Error("VEHICLE_CHANGED")
        }
        saveVehicleCrop(kind, vin, source, image, crop, request.url, reusingSource)
      }
    } catch (e) {
      setError(e instanceof Error && e.message === "VEHICLE_CHANGED"
        ? "当前车辆已切换，请取消后重新选择。" : "图片保存失败，请调整取景或换一张图片再试。")
      saving.current = false
      setBusy(false)
      return
    }
    onSaved(kind, vin)
  }
  return (
    <VStack spacing={14} padding={{ horizontal: 18, top: 20 }} presentationDetents={["large"]}
      presentationDragIndicator="visible" interactiveDismissDisabled={busy}>
      <HStack>
        <Button title="取消" action={onCancel} disabled={busy} />
        <Spacer />
        <Text font="headline">{wall ? "调整组件背景" : kind === "car" ? "调整车辆图片" : "调整车辆标志"}</Text>
        <Spacer />
        <Button title={busy ? "保存中" : "保存"} action={() => { void save() }}
          disabled={busy} buttonStyle="borderedProminent" />
      </HStack>
      {error ? <Text font="caption" foregroundStyle="#FF453A">{error}</Text> : null}
      {wall ? <SizePicker value={variant} onChange={setVariant} /> : null}
      <ScrollView>
        <VStack spacing={14} padding={{ bottom: 18 }} frame={{ maxWidth: Infinity }} disabled={busy}>
          <CropStage key={target} layer={layer} width={width} onEdit={edit}>
            {wall ? (
              <DashboardPreview data={data} variant={variant} width={width} layer={layer} dim={dim} hideInfo={hideInfo} />
            ) : (
              <ZStack frame={{ width, height }} background={{ light: "#EAF2FF", dark: "#10233F" }}
                clipShape={{ type: "rect", cornerRadius: 8 }} allowsHitTesting={false}>
                <CroppedLayer {...layer} width={width} />
              </ZStack>
            )}
          </CropStage>
          <HStack spacing={8}>
            <Image systemName="minus.magnifyingglass" foregroundStyle="secondaryLabel" />
            <Slider min={minZoom(source, target)} max={MAX_ZOOM} step={0.01} value={crop.zoom}
              label={<Text>图片缩放</Text>} labelsHidden
              onChanged={value => edit(zoomCrop(source, target, crop, value))} />
            <Image systemName="plus.magnifyingglass" foregroundStyle="secondaryLabel" />
            <Text font="caption" monospacedDigit frame={{ width: 44 }}>{`${Math.round(crop.zoom * 100)}%`}</Text>
          </HStack>
          <HStack spacing={12}>
            {wall ? (
              <Button title={hideInfo ? "显示车况" : "只看背景"} action={() => setHideInfo(value => !value)} />
            ) : (
              <Button title="完整显示" action={() => edit({ ...CENTER, zoom: fitZoom(source, target) })} />
            )}
            {!wall ? <Button title="填满画框" action={() => edit(CENTER)} /> : null}
            <Spacer />
            <Button title="重置" action={() => edit(initialCrop(source, target))} />
          </HStack>
          {wall ? <DimPicker value={dim} onChange={setDim} /> : null}
          <Text font="caption" foregroundStyle="secondaryLabel" frame={{ maxWidth: Infinity, alignment: "leading" }}>
            {wall
              ? "拖动背景，双指或滑杆缩放。两个尺寸可分别调整，保存时一起应用。"
              : "拖动图片调整位置，双指或滑杆缩放。浅蓝或深蓝底色仅用于取景，留白会保留透明。"}
          </Text>
          {wall ? <ThemeTip title={data.activeTheme} /> : (
            <VStack spacing={10} alignment="leading">
              <Text font="headline">组件预览</Text>
              <PreviewRow data={data} layer={layer} />
            </VStack>
          )}
        </VStack>
      </ScrollView>
    </VStack>
  )
}

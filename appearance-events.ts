// 首页和两条「自定义外观」入口在同一进程内，只有保存完成后才通知。
// 不传递图片本身，首页和组件始终读取同一份已落盘的图片。
const carImageListeners = new Set<(key: string) => void>()

export function onCarImageChanged(vin: string | undefined, refresh: () => void): () => void {
  const key = vin?.trim().toUpperCase() ?? ""
  const listener = (changed: string) => {
    if (changed === key || !changed) refresh()
  }
  carImageListeners.add(listener)
  return () => { carImageListeners.delete(listener) }
}

export function notifyCarImageChanged(vin?: string): void {
  const key = vin?.trim().toUpperCase() ?? ""
  for (const listener of carImageListeners) listener(key)
}

import { Button, List, Picker, Section, Text, Widget, type WidgetFamily, useState } from "scripting"
import { HOLIDAY_IDS, holidayLabel } from "./holiday-themes"

export function WidgetPreviewPage() {
  const [selection, setSelection] = useState("auto")
  const [tone, setTone] = useState("auto")
  const names: Record<string, string> = { auto: "跟随当前设置", normal: "日常外观" }
  for (const id of HOLIDAY_IDS) names[id] = holidayLabel(id)
  const preview = async (family: WidgetFamily) => {
    // 锁屏只预览节日图标，实际配色交给系统。
    const desktopTone = !family.startsWith("accessory") && (tone === "light" || tone === "dark") ? tone : undefined
    const options: Record<string, string> = {}
    for (const key of Object.keys(names)) {
      options[names[key]] = JSON.stringify({
        holidayPreview: key,
        appearancePreview: desktopTone,
      })
    }
    await Widget.preview({ family, parameters: { options, default: names[selection] } })
  }
  return (
    <List navigationTitle="组件预览" navigationBarTitleDisplayMode="inline">
      <Section footer={<Text font="caption">选「跟随当前设置」查看今天的效果，也可以指定节日试看。预览配色仅用于桌面，预览不会更改设置。</Text>}>
        <Picker title="预览外观" pickerStyle="menu" value={selection} onChanged={setSelection}>
          <Text tag="auto">{names.auto}</Text>
          <Text tag="normal">{names.normal}</Text>
          {HOLIDAY_IDS.map(id => (
            <Text key={id} tag={id}>{holidayLabel(id)}</Text>
          ))}
        </Picker>
        <Picker title="预览配色" pickerStyle="menu" value={tone} onChanged={setTone}>
          <Text tag="auto">跟随当前设置</Text>
          <Text tag="light">浅色</Text>
          <Text tag="dark">深色</Text>
        </Picker>
      </Section>
      <Section header={<Text font="headline">桌面组件</Text>}
        footer={<Text font="caption">节日图案每格约代表 10% 的油量或电量。</Text>}>
        <Button title="小号" systemImage="square" action={() => void preview("systemSmall")} />
        <Button title="中号" systemImage="rectangle" action={() => void preview("systemMedium")} />
        <Button title="大号" systemImage="square.fill" action={() => void preview("systemLarge")} />
      </Section>
      <Section header={<Text font="headline">锁屏组件</Text>}
        footer={<Text font="caption">单行在时间上方，圆形和矩形在下方。颜色随系统变化，有车况提醒时优先显示提醒。</Text>}>
        <Button title="锁屏圆形" systemImage="circle" action={() => void preview("accessoryCircular")} />
        <Button title="锁屏矩形" systemImage="rectangle.inset.filled" action={() => void preview("accessoryRectangular")} />
        <Button title="锁屏单行" systemImage="text.alignleft" action={() => void preview("accessoryInline")} />
      </Section>
    </List>
  )
}

import { Button, HStack, Image, List, Picker, Section, Spacer, Text, VStack, useState } from "scripting"
import { CURRENT_VERSION } from "./changelog"
import { holidayLabel, holidayMode, isHolidayId } from "./holiday-themes"
import { loadSettings, widgetAppearance } from "./storage"
import { BACKGROUNDS, DATA, FAMILY_NAMES, MAPS, STAGES, readReport, type FamilyKey } from "./widget-report"

const families = Object.keys(FAMILY_NAMES) as FamilyKey[]
const symptoms = ["白板 / 白屏", "图片或主题异常", "数据没刷新", "排版异常", "其他"]
const colors = { system: "跟随系统", light: "浅色", dark: "深色" }

function mostRecent(): FamilyKey {
  let id: FamilyKey = "systemMedium", at = 0
  for (const family of families) {
    const recent = readReport(family).latest
    if (recent && recent.at > at) { at = recent.at; id = family }
  }
  return id
}

function time(value?: number) {
  if (!value || !Number.isFinite(value)) return "—"
  const d = new Date(value)
  const pad = (n: number) => String(n).padStart(2, "0")
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
    pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds())
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <HStack spacing={6}>
      <Text font={13} foregroundStyle="secondaryLabel">{label}</Text>
      <Spacer minLength={0} />
      <Text font={14} lineLimit={1} minScaleFactor={0.72}>{value}</Text>
    </HStack>
  )
}

export function WidgetFeedbackPage() {
  const [family, selectFamily] = useState<FamilyKey>(mostRecent)
  const [symptom, selectSymptom] = useState(symptoms[0])
  const [previous, selectPrevious] = useState(false)
  const [report, setReport] = useState(() => readReport(family))
  const reload = (id: FamilyKey) => {
    selectFamily(id)
    selectPrevious(false)
    setReport(readReport(id))
  }
  const showIssue = !!report.issue && report.issue.at !== report.latest?.at
  const alternate = showIssue ? report.issue : report.previous
  const alternateLabel = showIssue ? "上次异常" : "上一次"
  const run = previous && alternate ? alternate : report.latest
  const waiting = !!run && !run.result && run.stage !== "done"
  const status = !run ? "尚无运行记录" : run.result === "placeholder" ? "已提交提示页" :
    run.result === "error" ? "提交失败" : !waiting ? STAGES.done :
    Date.now() - run.at < 10000 ? "运行中" : "未记录到提交"
  const settings = loadSettings()
  const configured = holidayMode(settings)
  const mode = configured === "auto" ? "自动换装" : configured ? holidayLabel(configured) : "日常"
  const theme = run?.theme === undefined ? undefined : isHolidayId(run.theme) ? holidayLabel(run.theme) : "日常"
  const skin = run?.appearance ?? widgetAppearance(settings)
  const familyName = run && family === "preview" ? FAMILY_NAMES[run.family] + "预览" : FAMILY_NAMES[family]
  const version = run && /^\d+\.\d+\.\d+$/.test(run.version) ? run.version : CURRENT_VERSION
  const os = (Device.isiPad ? "iPadOS " : "iOS ") + (Device.systemVersion || "—")
  const onLockScreen = (run?.family ?? family).startsWith("accessory")
  return (
    <List navigationTitle="小组件问题反馈" navigationBarTitleDisplayMode="inline"
      onAppear={() => reload(family)}>
      <Section footer={<Text font="caption">选好出问题的组件和现象，截这页发给开发者就好。</Text>}>
        <Picker title="哪个组件" pickerStyle="menu" value={family} onChanged={(value: string) => reload(value as FamilyKey)}>
          {families.map(id => <Text key={id} tag={id}>{FAMILY_NAMES[id]}</Text>)}
        </Picker>
        <Picker title="遇到的问题" pickerStyle="menu" value={symptom} onChanged={selectSymptom}>
          {symptoms.map(item => <Text key={item} tag={item}>{item}</Text>)}
        </Picker>
      </Section>
      <Section footer={<Text font="caption">只在本机记录，不会自动发送。截图无需附带账号、车牌、位置或网络日志。</Text>}>
        <VStack alignment="leading" spacing={9} padding={{ vertical: 5 }}>
          <HStack spacing={6}>
            <Image systemName={status === STAGES.done ? "doc.text" : "exclamationmark.circle"}
              foregroundStyle={status === STAGES.done ? "#166DFF" : "#E58C14"} />
            <Text font={16} fontWeight="semibold">{status}</Text>
            <Spacer minLength={0} />
            <Text font="caption" foregroundStyle="secondaryLabel">{previous && alternate ? alternateLabel : "最近一次"}</Text>
          </HStack>
          <Line label={familyName} value={`v${version} · ${os}`} />
          {run ? (
            <VStack spacing={9}>
              <Line label="运行时间" value={time(run.at)} />
              <Line label="最后一步" value={`${STAGES[run.stage] || "—"} · ${Math.round(run.ms)} ms`} />
              <Line label={theme ? "当时主题" : "当前设置"} value={`${theme ?? mode} · ${onLockScreen ? "系统配色" : colors[skin]}`} />
              {run.background && !onLockScreen ? <Line label="背景" value={BACKGROUNDS[run.background]} /> : null}
              {run.car != null ? <Line label="图片" value={`${run.car ? "车图已加载" : "占位图标"} · ${run.logo ? "自定义车标" : "内置车标"}`} /> : null}
              {run.map ? <Line label="地图" value={MAPS[run.map]} /> : null}
              {run.data ? <Line label="车况" value={DATA[run.data]} /> : null}
              {run.synced ? <Line label="上次同步" value={time(run.synced)} /> : null}
              {run.interval ? <Line label="刷新间隔" value={Number(run.interval) + " 分钟"} /> : null}
            </VStack>
          ) : (
            <VStack spacing={9}>
              <Line label="当前设置" value={mode + " · " + colors[skin]} />
              <Text font="caption" foregroundStyle="secondaryLabel">还没读到这个尺寸的记录。确认组件选中了「BMW MINI 小助手」并打开「远程更新」。仍是白板也可以直接截图。</Text>
            </VStack>
          )}
          {status === STAGES.done ? <Text font="caption" foregroundStyle="secondaryLabel">脚本已提交内容，无法确认系统最终显示的画面。</Text> : null}
        </VStack>
        {alternate ? <Button title={previous ? "查看最近一次运行" : "查看" + alternateLabel + "记录"} action={() => selectPrevious(!previous)} /> : null}
        <Button title="重新读取记录" systemImage="arrow.clockwise" action={() => reload(family)} />
      </Section>
    </List>
  )
}

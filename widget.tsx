import { HStack, Image, Text, VStack, Widget } from "scripting"
import { installURL, notice } from "./migration"

function migrationCard() {
  switch (Widget.family) {
    case "accessoryCircular":
      return <VStack spacing={1} widgetURL={installURL} accessibilityLabel={notice}>
        <Image systemName="arrow.down.circle" font={18}/>
        <Text font={11}>旧版</Text>
      </VStack>
    case "accessoryInline":
      return <Text widgetURL={installURL}>旧版 · 点击添加 Gitee 最新版</Text>
    case "accessoryRectangular":
      return <VStack spacing={2} alignment="leading" widgetURL={installURL}>
        <Text font={13} fontWeight="semibold" lineLimit={2} minScaleFactor={0.78}>{notice}</Text>
        <Text font={11}>Gitee ↗</Text>
      </VStack>
    default: {
      const small = Widget.family === "systemSmall"
      return <VStack widgetURL={installURL} spacing={small ? 9 : 12}
        widgetBackground={{light:"#F2F6FD", dark:"#101B2C"}} padding={small ? 8 : 12}>
        <Text font={small ? 14 : 17} fontWeight="semibold" multilineTextAlignment="center"
          foregroundStyle={{light:"#132136",dark:"#F4F7FC"}} lineLimit={3} minScaleFactor={0.78}>{notice}</Text>
        <HStack spacing={5} font={small ? 12 : 14} foregroundStyle={{light:"#095BBC",dark:"#87BEFF"}}>
          <Text>Gitee 最新版</Text>
          <Image systemName="arrow.up.right"/>
        </HStack>
      </VStack>
    }
  }
}

Widget.present(migrationCard(), { reloadPolicy: { policy: "never" } })

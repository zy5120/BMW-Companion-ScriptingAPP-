import { Image, Link, Navigation, Script, Text, VStack, Widget } from "scripting"
import { installURL, notice } from "./migration"

async function main() {
  try {
    try { Widget.reloadAll() } catch {}
    await Navigation.present({element:
      <VStack spacing={20} padding={24} frame={{maxWidth:420}}>
        <Image systemName="arrow.down.circle" font={44} foregroundStyle="systemBlue"/>
        <Text font="title3" fontWeight="semibold" multilineTextAlignment="center">{notice}</Text>
        <Link url={installURL} buttonStyle="borderedProminent">
          <Text font="headline" frame={{minHeight:36}} padding={{horizontal:12}}>从 Gitee 添加最新版</Text>
        </Link>
      </VStack>
    })
  } finally {
    Script.exit()
  }
}

void main()

import { Intent, Script } from "scripting"
import { installURL, notice } from "./migration"

Script.exit(Intent.text(notice + "\nGitee " + installURL))

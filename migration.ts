// 保持旧版脚本标识。固定链接始终交由 Scripting 在用户确认后导入。
const source = "https://gitee.com/zy5120/bmw-mini-linker/releases/download/stable/BMW-MINI-Linker.zip"
export const installURL = "https://www.scripting.fun/import_scripts/?urls=" + encodeURIComponent(JSON.stringify([source]))
export const notice = "此为旧版本小组件，请点击重新添加最新版"

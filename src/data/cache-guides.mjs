// Guidance for WeChat/QQ caches. TV never opens or cleans those folders itself,
// so the text is all the 更多 page offers: where to click inside the app.
export const cacheGuides = [
  {
    name: '微信',
    label: '微信缓存',
    title: '微信清理指引',
    text: '请点击微信左下角的“三横线”菜单，打开“设置”，找到“文件管理”或“存储空间”里的缓存清理入口。',
    caution: '这里只建议清理明确标记的缓存和临时文件，不要删除聊天记录、未备份的图片视频或 WeChat Files 文件。'
  },
  {
    name: 'QQ',
    label: 'QQ 缓存',
    title: 'QQ 清理指引',
    text: '请点击 QQ 左下角的主菜单（三横线），打开“设置”，找到“文件管理”或“存储空间”里的缓存清理入口。',
    caution: '只清理缓存、临时文件和日志；不要勾选聊天记录，也不要删除自定义保存路径中的重要文件。'
  }
]

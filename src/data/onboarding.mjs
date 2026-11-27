import { WAITING_GAME_LABEL } from './waiting-game.mjs'

const tools = [
  { target: 'space', title: '空间', summary: '查大目录', text: '查看空间分布，也能查重复文件和大文件。' },
  { target: 'search', title: '搜索', summary: '找文件和应用', text: '按名称、路径或大小查找文件和应用。' },
  { target: 'inspect', title: '文件识别', summary: '看用途和删除影响', text: '选个不认识或想删的文件，看看它有什么用、删了会怎样，以及软件是怎么判断的。' },
  { target: 'recycle', title: '回收站', summary: '恢复或清空文件', text: '查看回收站里的文件，按需恢复或清空。' }
]

export function onboardingSteps() {
  return [
    {
      target: 'welcome', overview: true, ordered: true, title: '推荐使用顺序',
      text: '删除或卸载前请自己确认，拿不准的文件先保留。',
      routes: [
        { entry: '日常清理', goal: '先清理缓存' },
        { entry: '应用和卸载残留', goal: '看看有没有很久不用的应用，以及卸载后留下的文件' },
        { entry: '更多 → 冷门技巧', goal: '按 Windows、常用软件、Steam 板块找更多腾空间办法' }
      ]
    },
    { target: 'scan', title: '日常清理', text: '主要用来清理缓存；连接 AI 助手后，还可点「AI 发现缓存」补充未覆盖的软件缓存。拿不准能不能删可点「识别」看看，不想再列入清单就加入忽略项。' },
    { target: 'apps', title: '应用', text: '按占用大小找出不用的应用，再决定是否卸载。' },
    { target: 'leftovers', title: '卸载残留', text: '检查应用卸载后留下的文件，确认后再清理。' },
    { target: 'monitor', title: '磁盘监管', text: '可以预约或手动记录，对比两次检查之间磁盘占用变了多少，哪些文件增加得最多。' },
    { target: 'more', title: '更多', text: '管理开机启动项，按 Windows、常用软件和 Steam 板块查看冷门腾空间技巧，了解微信和 QQ 缓存清理方法，也可以重看这份指引。' },
    { target: 'tools', overview: true, title: '工具', text: '这里有帮你分析和了解磁盘空间占用的工具。',
      routes: tools.map(item => ({ entry: item.title, goal: item.summary })) },
    ...tools.map(item => ({ ...item, tool: true })),
    { target: 'settings', title: '设置', text: `在这里设置定期审查、开机自启、默认 AI 助手和空间不足提醒。开启开机自启和空间不足提醒后，才能在登录 Windows 时自动检查并提醒。识别文件或用「AI 发现缓存」前，请先配置 AI 助手并测试连接。还可以开关「${WAITING_GAME_LABEL}」，或整理旧的检查清单。清除清单后，下次检查可能会慢一些。` }
  ]
}

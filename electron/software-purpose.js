const path = require('node:path')

function displayName(input) {
  return String(input?.name || input?.productName || path.basename(input?.executablePath || '', '.exe') || '这个软件').trim()
}

function normalizedText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_.-]+/g, ' ')
}

const PURPOSE_RULES = [
  {
    category: 'system-component', label: '显卡调校工具', confidence: 0.995,
    pattern: /msi afterburner|afterburner|armoury crate|asus armoury/,
    summary: (name) => `${name} 是用于监控、调节显卡或电脑硬件性能的硬件管理工具。`
  },
  {
    category: 'utility', label: '外设管理工具', confidence: 0.995,
    pattern: /logitech g hub|razer synapse|steelseries gg|nzxt cam|corsair icue/,
    summary: (name) => `${name} 是用于配置键鼠、耳机、灯效或其他电脑外设的管理工具。`
  },
  {
    category: 'system-component', label: '硬件检测工具', confidence: 0.995,
    pattern: /hwinfo|hwmonitor|crystaldiskinfo|crystal disk info|speccy/,
    summary: (name) => `${name} 是用于查看硬件型号、温度、健康状态或运行参数的检测工具。`
  },
  {
    category: 'utility', label: '固态硬盘管理工具', confidence: 0.995,
    pattern: /samsung magician|crucial storage executive|wd dashboard|intel ssd toolbox/,
    summary: (name) => `${name} 是用于查看固态硬盘状态、更新固件和执行维护操作的存储管理工具。`
  },
  {
    category: 'utility', label: '磁盘分区工具', confidence: 0.995,
    pattern: /diskgenius|minitool partition|easeus partition|aomei partition|partition assistant/,
    summary: (name) => `${name} 是用于管理磁盘分区、文件系统和磁盘空间的维护工具。`
  },
  {
    category: 'utility', label: '备份恢复工具', confidence: 0.995,
    pattern: /acronis|macrium reflect|easeus todo backup|veeam agent|paragon backup|cobian backup/,
    summary: (name) => `${name} 是用于创建备份、制作系统镜像和恢复文件或系统的工具。`
  },
  {
    category: 'cloud-download', label: '文件同步工具', confidence: 0.995,
    pattern: /synology drive|synology hyper backup|freefilesync|goodsync|resilio sync|syncthing/,
    summary: (name) => `${name} 是用于在电脑、服务器或云端之间同步和备份文件的工具。`
  },
  {
    category: 'security', label: '加密存储工具', confidence: 0.995,
    pattern: /veracrypt|cryptomator|bitlocker/,
    summary: (name) => `${name} 是用于加密磁盘、文件夹或移动存储内容的安全工具。`
  },
  {
    category: 'security', label: '密码管理工具', confidence: 0.995,
    pattern: /keepass|bitwarden|1password|dashlane|lastpass/,
    summary: (name) => `${name} 是用于安全保存、生成和填写账号密码的密码管理工具。`
  },
  {
    category: 'office', label: 'OCR 扫描工具', confidence: 0.995,
    pattern: /abbyy finereader|finereader|omnipage|onenote ocr|\bocr\b/,
    summary: (name) => `${name} 是用于从扫描件或图片中识别文字并转换为可编辑文档的 OCR 工具。`
  },
  {
    category: 'office', label: '翻译工具', confidence: 0.995,
    pattern: /deepl|有道翻译|youdao translator|google translate|彩云小译|papago/,
    summary: (name) => `${name} 是用于翻译文本、文档或网页内容的语言工具。`
  },
  {
    category: 'office', label: '财务管理软件', confidence: 0.995,
    pattern: /quickbooks|quicken|金蝶|用友|yonyou|kingdee|moneydance/,
    summary: (name) => `${name} 是用于记账、财务核算、发票或企业经营数据管理的软件。`
  },
  {
    category: 'office', label: '学习与文献管理工具', confidence: 0.995,
    pattern: /zotero|mendeley|anki|calibre|overleaf|kindle/,
    summary: (name) => `${name} 是用于管理学习资料、论文文献、电子书或记忆卡片的工具。`
  },
  {
    category: 'design', label: '出版排版工具', confidence: 0.995,
    pattern: /adobe indesign|\bindesign\b|coreldraw|affinity publisher|quarkxpress/,
    summary: (name) => `${name} 是用于书籍、海报、杂志或印刷品排版设计的出版工具。`
  },
  {
    category: 'development', label: '嵌入式开发工具', confidence: 0.995,
    pattern: /arduino ide|platformio|stm32cubeide|keil uvision|\bkeil\b|mplab x|esp idf|esp-idf/,
    summary: (name) => `${name} 是用于编写、编译和烧录单片机、开发板或嵌入式设备程序的开发工具。`
  },
  {
    category: 'development', label: '云端与自动化运维工具', confidence: 0.995,
    pattern: /aws cli|azure cli|terraform|jenkins|gitlab runner|ansible|\bhelm\b/,
    summary: (name) => `${name} 是用于部署云资源、自动执行构建或管理服务器环境的运维工具。`
  },
  {
    category: 'design', label: 'Adobe 图像处理工具', confidence: 0.995,
    pattern: /adobe photoshop|\bphotoshop\b/,
    summary: (name) => `${name} 是用于修图、合成、绘画和图像处理的 Adobe 图像创作工具。`
  },
  {
    category: 'design', label: 'Adobe 矢量设计工具', confidence: 0.995,
    pattern: /adobe illustrator|\billustrator\b/,
    summary: (name) => `${name} 是用于制作矢量图形、图标、插画和排版素材的 Adobe 设计工具。`
  },
  {
    category: 'video-editor', label: 'Adobe 视频后期工具', confidence: 0.995,
    pattern: /adobe premiere|premiere pro|\bafter effects\b/,
    summary: (name) => `${name} 是用于剪辑视频、制作字幕、特效或动态图形的 Adobe 视频后期工具。`
  },
  {
    category: 'photo', label: 'Adobe 照片管理工具', confidence: 0.995,
    pattern: /adobe lightroom|\blightroom\b/,
    summary: (name) => `${name} 是用于整理、调色和批量处理照片的 Adobe 摄影工具。`
  },
  {
    category: 'office', label: 'Adobe PDF 工具', confidence: 0.995,
    pattern: /adobe acrobat|acrobat reader|\bacrobat\b/,
    summary: (name) => `${name} 是用于阅读、编辑、签署和转换 PDF 文档的 Adobe 工具。`
  },
  {
    category: 'development', label: '代码编辑器', confidence: 0.995,
    pattern: /visual studio code|vs code|\bvscode\b/,
    summary: (name) => `${name} 是用于编写、调试和管理代码项目的代码编辑器。`
  },
  {
    category: 'development', label: '集成开发环境（开发工具）', confidence: 0.995,
    pattern: /microsoft visual studio|\bvisual studio\b|intellij idea|pycharm|webstorm|rider|clion/,
    summary: (name) => `${name} 是用于编写、调试、构建和管理软件项目的集成开发环境（开发工具）。`
  },
  {
    category: 'development', label: 'Python 开发环境', confidence: 0.995,
    pattern: /\bpython(?: launcher)?\b|anaconda|anaconda3|miniconda|miniconda3/,
    summary: (name) => `${name} 是用于运行 Python 程序、管理开发环境和安装 Python 包的工具。`
  },
  {
    category: 'development', label: 'JavaScript 运行环境', confidence: 0.995,
    pattern: /^node$|\b(?:node js|nodejs|npm|yarn|pnpm)\b/,
    summary: (name) => `${name} 是用于运行 JavaScript 程序、安装依赖和构建前端项目的开发环境。`
  },
  {
    category: 'development', label: '数据分析工具', confidence: 0.995,
    pattern: /\bmatlab\b|mathworks|rstudio|jupyter|jupyterlab/,
    summary: (name) => `${name} 是用于编写分析代码、处理数据、运行计算或绘制结果的数据分析工具。`
  },
  {
    category: 'database', label: '数据库服务或管理工具', confidence: 0.995,
    pattern: /postgresql|postgres|mongodb|mongo db|mariadb|redis server|redis/,
    summary: (name) => `${name} 是用于保存、查询或管理结构化数据的数据库服务或管理工具。`
  },
  {
    category: 'development', label: '容器开发工具', confidence: 0.995,
    pattern: /docker desktop|\bdocker\b|kubernetes|\bkubectl\b/,
    summary: (name) => `${name} 是用于构建、运行和管理容器化应用及开发环境的工具。`
  },
  {
    category: 'development', label: '代码版本管理工具', confidence: 0.995,
    pattern: /github desktop|gitkraken|gitlab|sourcetree/,
    summary: (name) => `${name} 是用于提交、切换、比较和同步代码版本的协作工具。`
  },
  {
    category: 'game-development', label: '游戏开发引擎', confidence: 0.995,
    pattern: /unity hub|unity editor|\bunity\b|unreal engine|unrealengine|godot engine|\bgodot\b/,
    summary: (name) => `${name} 是用于制作游戏、组织场景资源、编写逻辑并导出程序的开发引擎。`
  },
  {
    category: 'network', label: '文件传输工具', confidence: 0.995,
    pattern: /filezilla|winscp|cyberduck/,
    summary: (name) => `${name} 是用于通过 FTP、SFTP 或其他协议传输和管理远程文件的工具。`
  },
  {
    category: 'network', label: '远程连接工具', confidence: 0.995,
    pattern: /putty|mobaxterm|securecrt|remmina/,
    summary: (name) => `${name} 是用于通过 SSH、远程桌面或终端连接其他电脑和服务器的工具。`
  },
  {
    category: 'network', label: '虚拟组网工具', confidence: 0.995,
    pattern: /tailscale|zerotier|wireguard/,
    summary: (name) => `${name} 是用于建立加密连接或虚拟局域网，让设备能够安全互相访问的网络工具。`
  },
  {
    category: 'communication', label: '团队协作工具', confidence: 0.995,
    pattern: /notion|obsidian|slack|microsoft teams|discord/,
    summary: (name) => `${name} 是用于记录资料、沟通协作、共享文件或管理团队信息的工作工具。`
  },
  {
    category: 'recording', label: '屏幕录制工具', confidence: 0.995,
    pattern: /obs studio|\bobs64\b|\baudacity\b|bandicam/,
    summary: (name) => `${name} 是用于录制屏幕、声音或直播内容的影音制作工具。`
  },
  {
    category: 'music-production', label: '音乐制作工具', confidence: 0.995,
    pattern: /fl studio|ableton live|\breaper\b|musescore|guitar pro/,
    summary: (name) => `${name} 是用于录音、编曲、混音或制作乐谱的音乐制作工具。`
  },
  {
    category: 'utility', label: '文件搜索或空间分析工具', confidence: 0.995,
    pattern: /everything|wiztree|spacesniffer|treesize/,
    summary: (name) => `${name} 是用于快速搜索文件、分析文件夹占用和查看磁盘空间的工具。`
  },
  {
    category: 'remote-support', label: '远程控制工具', confidence: 0.995,
    pattern: /anydesk|teamviewer|todesk|向日葵/,
    summary: (name) => `${name} 是用于远程查看、控制或协助另一台电脑的工具。`
  },
  {
    category: 'design', label: '三维创作工具', confidence: 0.99,
    pattern: /maxon cinema 4d|\bcinema 4d\b/,
    summary: (name) => `${name} 是用于三维建模、动画、渲染和视觉效果制作的创作工具。`
  },
  {
    category: 'database', label: '数据库工具', confidence: 0.99,
    pattern: /\bmysql\b|mysql server|mysql workbench|mysql router|mysql documents|mysql examples|mysql documentation/,
    summary: (name) => `${name} 是用于数据库服务、管理、连接或学习资料的 MySQL 工具。`
  },
  {
    category: 'office', label: 'PDF 工具', confidence: 0.99,
    pattern: /极光pdf|fastpdf|pdf阅读|pdf转换/,
    summary: (name) => `${name} 是用于阅读、转换或处理 PDF 文档的工具。`
  },
  {
    category: 'video-editor', label: '视频工具', confidence: 0.99,
    pattern: /hgsvidconversion|hgsvideoconversion|视频转换/,
    summary: (name) => `${name} 是用于转换、处理或导出视频文件的视频工具。`
  },
  {
    category: 'development', label: '版本控制工具', confidence: 0.99,
    pattern: /^git$|git development community/,
    summary: (name) => `${name} 是用于管理代码版本、分支和协作记录的版本控制工具。`
  },
  {
    category: 'media', label: '投屏工具', confidence: 0.99,
    pattern: /傲软投屏|apowermirror/,
    summary: (name) => `${name} 是用于将电脑或移动设备画面投放到其他屏幕的投屏工具。`
  },
  {
    category: 'utility', label: '文件管理工具', confidence: 0.99,
    pattern: /联想超级文件|lenovo super file|lefile/,
    summary: (name) => `${name} 是用于浏览、整理和管理电脑文件的文件管理工具。`
  },
  {
    category: 'system-component', label: 'Java 运行环境', confidence: 0.99,
    pattern: /java 8 update|java runtime|\bjre\b|openjdk/,
    summary: (name) => `${name} 是 Java 程序运行所需的运行环境，通常由其他软件调用。`
  },
  {
    category: 'ai-creative', label: 'AI 创作工具', confidence: 0.99,
    pattern: /comfyui/,
    summary: (name) => `${name} 是用于搭建图像生成工作流和运行 AI 创作模型的工具。`
  },
  {
    category: 'network', label: '网络代理工具', confidence: 0.99,
    pattern: /clash verge|clash plus/,
    summary: (name) => `${name} 是用于管理网络代理、规则和连接线路的工具。`
  },
  {
    category: 'utility', label: '卸载工具', confidence: 0.99,
    pattern: /hibit uninstaller|geek uninstaller|revo uninstaller/,
    summary: (name) => `${name} 是用于卸载应用并清理相关残留的系统维护工具。`
  },
  {
    category: 'media', label: 'Flash 内容与播放器管理工具', confidence: 0.995,
    pattern: /flash中心|flashcenter/,
    summary: (name) => `${name} 是重橙网络提供的 Flash Player 管理工具，可安装、更新和修复 Flash 组件，也提供 SWF 播放、网页浏览及 Flash 游戏等内容。`
  },
  {
    category: 'system-component', label: 'Flash 运行组件', confidence: 0.99,
    pattern: /flash player|macromed|adobe flash/,
    summary: (name) => `${name} 是旧式 Flash 内容的运行组件，用于在兼容环境播放 SWF 或支持 Flash 的网页内容。`
  },
  {
    category: 'network', label: '网络连接工具', confidence: 0.99,
    pattern: /ssl vpn|inode client|vpn client/,
    summary: (name) => `${name} 是用于连接单位或学校专用网络的 VPN 客户端。`
  },
  {
    category: 'utility', label: '系统维护工具', confidence: 0.99,
    pattern: /dll系统修复|sysfixmaster|系统修复/,
    summary: (name) => `${name} 是用于检查或修复 Windows 程序组件问题的系统维护工具。`
  },
  {
    category: 'app-store', label: '应用商店', confidence: 0.99,
    pattern: /联想应用商店|lenovo app store|lenovoappstorenotify/,
    summary: (name) => `${name} 是用于查找、安装和更新应用的应用商店。`
  },
  {
    category: 'game-platform', label: '游戏平台', confidence: 0.99,
    pattern: /米哈游启动器|mihoyo launcher|hoyoplay|star rail|hkrpg/,
    summary: (name) => `${name} 是用于下载、更新和启动米哈游游戏的游戏平台。`
  },
  {
    category: 'network', label: '网络分析工具', confidence: 0.99,
    pattern: /\bethereal\b|wireshark/,
    summary: (name) => `${name} 是用于捕获、分析和排查网络通信数据的网络工具。`
  },
  {
    category: 'network', label: '网络模拟工具', confidence: 0.99,
    pattern: /cisco packet tracer|packet tracer/,
    summary: (name) => `${name} 是用于模拟路由器、交换机和网络拓扑的网络教学工具。`
  },
  {
    category: 'graphics', label: '显卡管理工具', confidence: 0.99,
    pattern: /nvidia app/,
    summary: (name) => `${name} 是用于管理 NVIDIA 显卡驱动、设置和游戏功能的工具。`
  },
  {
    category: 'media', label: '短视频应用', confidence: 0.99,
    pattern: /抖音|douyin/,
    summary: (name) => `${name} 是用于观看、创作和发布短视频内容的应用。`
  },
  {
    category: 'utility', label: '软件管理工具', confidence: 0.99,
    pattern: /adobe creative cloud/,
    summary: (name) => `${name} 是用于管理 Adobe 应用安装、更新和账号服务的工具。`
  },
  {
    category: 'system-component', label: '网络服务组件', confidence: 0.99,
    pattern: /^bonjour$|apple bonjour/,
    summary: (name) => `${name} 是用于局域网设备发现和连接的后台网络组件。`
  },
  {
    category: 'game-network', label: '游戏网络工具', confidence: 0.99,
    pattern: /uu加速器|网易 uu|netease.*uu|\buu\b|game accelerator/,
    summary: (name) => `${name} 是用于优化电脑游戏网络连接的加速工具。`
  },
  {
    category: 'system-component', label: '网络驱动组件', confidence: 0.99,
    pattern: /^npcap$|packet capture/,
    summary: (name) => `${name} 是供网络分析工具捕获数据包使用的系统驱动组件。`
  },
  {
    category: 'communication', label: '邮件组件', confidence: 0.99,
    pattern: /qqmail plugin|qqmailplugin/,
    summary: (name) => `${name} 是与 QQ 邮箱或邮件功能配套使用的插件组件。`
  },
  {
    category: 'utility', label: '游戏管理工具', confidence: 0.99,
    pattern: /legion zone|legionzone|联想游戏中心|电脑管家迁移|迁移文件/,
    summary: (name) => `${name} 是用于管理游戏、性能设置和游戏设备功能的工具。`
  },
  {
    category: 'personalization', label: '桌面美化工具', confidence: 0.99,
    pattern: /wallpaper engine|壁纸引擎/,
    summary: (name) => `${name} 是用于设置动态桌面壁纸和桌面效果的工具。`
  },
  {
    category: 'system-component', label: '系统维护组件', confidence: 0.99,
    pattern: /microsoft update health tools|update health tools/,
    summary: (name) => `${name} 是 Windows 更新维护组件，用于帮助系统保持更新和修复更新问题。`
  },
  {
    category: 'system-component', label: 'Adobe 授权验证服务', confidence: 0.995,
    pattern: /adobe genuine service|adobe genuine|^ags$/,
    summary: (name) => name + ' 是 Adobe Genuine Service（AGS）后台服务，用于定期验证 Adobe 应用授权状态，并在发现异常时提供正版提示。',
  },
  {
    category: 'system-component', label: 'Adobe 授权验证组件', confidence: 0.995,
    pattern: /adobegcclient/,
    summary: (name) => name + ' 是 Adobe Genuine Service 的客户端组件，用于配合 Adobe 应用完成授权验证和正版状态检查。',
  },
  {
    category: 'game-security', label: '游戏安全组件', confidence: 0.99,
    pattern: /punkbuster|anticheatexpert|easy anti.?cheat|battleye/,
    summary: (name) => `${name} 是游戏使用的反作弊或安全组件，用于检查游戏运行环境。`
  },
  {
    category: 'development', label: '开发组件', confidence: 0.99,
    pattern: /vs[_ ]coreeditorfonts|windows sdk addon|windows software development kit|python launcher/,
    summary: (name) => `${name} 是开发环境组件，用于支持程序开发、调试或构建。`
  },
  {
    category: 'system-component', label: '系统兼容组件', confidence: 0.99,
    pattern: /application compatibility fix database|microsoft gameinput|windows desktop runtime|adobe genuine service|adobegcclient|package cache|(?:intel|英特尔)(?:.*bluetooth)?|nvidia corporation|nvidia .*驱动|nvidia .*sdk|nvidia physx|nvidia usbc|nvidia hd 音频|nvidia frameview|wemeet|frameviewsdk|hdaudio\.driver/,
    summary: (name) => `${name} 是系统或软件运行组件，用于兼容性、运行支持或软件授权检查。`
  },
  {
    category: 'ai-assistant', label: 'AI 助手', confidence: 0.99,
    pattern: /豆包|doubao|小云雀|xiaoyunque/,
    summary: (name) => `${name} 是用于 AI 对话、内容处理或工作辅助的智能助手。`
  },
  {
    category: 'utility', label: '应用管理工具', confidence: 0.99,
    pattern: /windsoul软件管家|软件管家|pcmanager|winmanager/,
    summary: (name) => `${name} 是用于管理、安装或维护电脑应用的工具。`
  },
  {
    category: 'science', label: '数据分析与绘图', confidence: 0.98,
    pattern: /\borigin\s*pro\b|\boriginlab\b/,
    summary: (name) => `${name} 是用于分析实验数据、拟合曲线和绘制科研图表的工具。`
  },
  {
    category: 'recording', label: '录屏与直播', confidence: 0.98,
    pattern: /\bobs(?: studio|64|32)?\b|\bbandicam\b/,
    summary: (name) => `${name} 是用于屏幕录制、直播和混合画面与声音的工具。`
  },
  {
    category: 'game-platform', label: '游戏平台', confidence: 0.99,
    pattern: /\bsteam\b|\bepic games launcher\b|\bepicgameslauncher\b|battle net|battlenet|ubisoft connect|\buplay\b|\bea app\b|\beadesktop\b|\borigin\b|gog galaxy|wegame|战网|完美世界竞技平台|xbox app/,
    summary: (name) => `${name} 是用于购买、下载、更新和启动电脑游戏的游戏平台。`
  },
  {
    category: 'game', label: '游戏', confidence: 0.93,
    pattern: /hogwarts\s*legacy|霍格沃茨|elden ring|cyberpunk 2077|minecraft|原神|崩坏|绝区零|zenless\s*zone\s*zero|英雄联盟|league of legends|valorant|绝地求生/,
    summary: (name) => `${name} 是安装在电脑上的游戏，用于本地游玩或连接游戏服务。`
  },
  {
    category: 'music-platform', label: '音乐平台', confidence: 0.99,
    pattern: /网易云音乐|cloudmusic|netease music|wangyiyunyinle|qq音乐|qqmusic|酷狗|kugou|酷我|kuwo|spotify|apple music|foobar2000|musicbee/,
    summary: (name) => `${name} 是用于播放、搜索和管理音乐的音乐平台。`
  },
  {
    category: 'video-editor', label: '视频剪辑工具', confidence: 0.99,
    pattern: /剪映|jianying|capcut|adobe premiere|premiere pro|davinci resolve|filmora|vegas pro|avidemux/,
    summary: (name) => `${name} 是用于视频剪辑、添加字幕和制作成片的视频编辑工具。`
  },
  {
    category: 'media', label: '影音软件', confidence: 0.96,
    pattern: /腾讯视频|爱奇艺|iqiyi|优酷|youku|哔哩哔哩|bilibili|\bvlc\b|potplayer|\bmpv\b|windows media player|kodi/,
    summary: (name) => `${name} 是用于播放或观看视频、音频内容的影音软件。`
  },
  {
    category: 'office', label: '办公软件', confidence: 0.98,
    pattern: /microsoft office|office 家庭|\bwinword\b|microsoft word|microsoft excel|powerpoint|\bwps(?: office| writer| spreadsheets| presentation| exe)\b|kingsoft|wpsoffice|libreoffice|openoffice|adobe acrobat|foxit|福昕/,
    summary: (name) => `${name} 是用于文档、表格、演示文稿或 PDF 处理的办公软件。`
  },
  {
    category: 'browser', label: '浏览器', confidence: 0.99,
    pattern: /google chrome|\bchrome\b|microsoft edge|microsoft edge application|\bmsedge\b|firefox|brave|vivaldi|opera|360安全浏览器|360极速浏览器|夸克浏览器/,
    summary: (name) => `${name} 是用于访问网站和使用网页应用的浏览器。`
  },
  {
    category: 'development', label: '开发工具', confidence: 0.99,
    pattern: /微信.*开发者工具|wechat devtools|miniprogram devtools/,
    summary: (name) => `${name} 是用于开发、调试和预览微信小程序的开发工具。`
  },
  {
    category: 'communication', label: '聊天与会议', confidence: 0.98,
    pattern: /微信|wechat|weixin|腾讯qq|\bqq\b|钉钉|dingtalk|飞书|lark|microsoft teams|discord|telegram|zoom|腾讯会议|企业微信|wxwork/,
    summary: (name) => `${name} 是用于聊天、语音视频或在线会议的通信软件。`
  },
  {
    category: 'cloud-download', label: '下载与网盘', confidence: 0.97,
    pattern: /迅雷|thunder|百度网盘|baidunetdisk|阿里云盘|夸克网盘|onedrive|dropbox|115网盘|motrix|internet download manager|\bidm\b/,
    summary: (name) => `${name} 是用于下载文件、同步数据或管理云端文件的工具。`
  },
  {
    category: 'development', label: '开发工具', confidence: 0.97,
    pattern: /visual studio code|microsoft vs code|\bvscode\b|\bcode exe\b|visual studio|intellij idea|pycharm|webstorm|android studio|eclipse|netbeans|trae|\bcodex\b|github desktop|githubdesktop|gitkraken|postman|docker desktop|微信开发者工具|anaconda|python|node js|jetbrains|cc switch/,
    summary: (name) => `${name} 是用于编程、调试、接口测试或管理开发环境的开发工具。`
  },
  {
    category: 'design', label: '设计创作工具', confidence: 0.97,
    pattern: /photoshop|illustrator|after effects|lightroom|blender|autocad|solidworks|figma|sketchbook|krita|gimp|canva/,
    summary: (name) => `${name} 是用于图片、动画、三维模型或视觉内容制作的设计工具。`
  },
  {
    category: 'security', label: '安全与清理工具', confidence: 0.98,
    pattern: /trashvoid|腾讯电脑管家|360安全卫士|火绒|huorong|ccleaner|malwarebytes|avast|kaspersky|卡巴斯基|电脑管家/,
    summary: (name) => `${name} 是用于电脑安全检查、系统维护或空间清理的工具。`
  },
  {
    category: 'archive', label: '压缩工具', confidence: 0.99,
    pattern: /7 zip|7zfm|winrar|bandizip|好压|2345好压|peazip/,
    summary: (name) => `${name} 是用于压缩、解压和管理压缩包的工具。`
  },
  {
    category: 'utility', label: '实用工具', confidence: 0.94,
    pattern: /everything|powertoys|notepad\+\+|rufus|ventoy|snipaste|ditto|spacesniffer|wiztree|treesize|geek uninstaller|revo uninstaller|obs studio|bandicam|向日葵|todesk|teamviewer|anydesk/,
    summary: (name) => `${name} 是用于完成特定电脑操作或提高使用效率的实用工具。`
  },
  {
    category: 'virtualization', label: '虚拟机工具', confidence: 0.98,
    pattern: /vmware|virtualbox|hyper v|parallels|夜神模拟器|雷电模拟器|蓝叠|bluestacks/,
    summary: (name) => `${name} 是用于运行虚拟机、模拟器或其他操作系统环境的工具。`
  },
  {
    category: 'system-component', label: '系统运行组件', confidence: 0.96,
    pattern: /microsoft visual c\+\+|redistributable|\.net runtime|\.net sdk|directx runtime|webview2 runtime|java runtime|openjdk|显卡驱动|graphics driver|nvidia driver|amd software chipset/,
    summary: (name) => `${name} 是供系统或其他软件调用的运行组件，通常不需要单独打开。`
  },
  {
    category: 'input-method', label: '输入法', confidence: 0.98,
    pattern: /搜狗输入法|百度输入法|讯飞输入法|qq输入法|小狼毫|rime|微软拼音/,
    summary: (name) => `${name} 是用于中文或多语言文字输入的输入法软件。`
  },
  {
    category: 'game', label: '游戏', confidence: 0.75,
    pattern: /\bgame\b|\bgame client\b|游戏客户端|游戏启动器/,
    summary: (name) => `${name} 是与电脑游戏运行或启动有关的软件。`
  },
  {
    category: 'utility', label: '实用工具', confidence: 0.68,
    pattern: /\btool\b|\butility\b|助手|管理器|转换器|查看器|编辑器/,
    summary: (name) => `${name} 是用于完成特定电脑操作的实用工具。`
  }
]

function describeSoftwarePurpose(input = {}) {
  const name = displayName(input)
  // Match the program's own identity before parent folders or a vendor name.
  const identity = [...(input.identityVerified ? [input.name, input.productName] : [input.productName, input.name]),
    path.win32.basename(input.executablePath || '', '.exe')].filter(Boolean)
  const specificRules = PURPOSE_RULES.filter(rule => rule.confidence >= 0.9)
  const genericRules = PURPOSE_RULES.filter(rule => rule.confidence < 0.9)
  let matched = identity.map(value => specificRules.find(rule => rule.pattern.test(normalizedText(value)))).find(Boolean)
  const target = String(input.executablePath || input.location || input.path || '')
  if (!matched && !input.identityVerified && /[\\/]steamapps[\\/]common[\\/]|[\\/]gog games[\\/]/i.test(target)) {
    matched = PURPOSE_RULES.find(rule => rule.category === 'game')
  }
  if (!matched) matched = specificRules.find(rule => rule.pattern.test(normalizedText(input.fileDescription)))
  if (!matched && !input.identityVerified) {
    const folders = target.split(/[\\/]/).filter(Boolean).slice(-3)
    // A platform directory must not turn its installed games or tools into the platform itself.
    matched = specificRules.find(rule => rule.category !== 'game-platform' &&
      folders.some(folder => rule.pattern.test(normalizedText(folder))))
  }
  if (!matched) matched = genericRules.find(rule => identity.some(value => rule.pattern.test(normalizedText(value))))
  if (!matched) {
    const roleText = normalizedText(identity.join(' ') + ' ' + (input.fileDescription || '') + ' ' + (input.identityVerified ? '' : target.split(/[\\/]/).filter(Boolean).slice(-3).join(' ')))
    const roleRules = [
      ['software-update', '软件更新组件', /updater?|update service|patch|upgrade/],
      ['background-service', '后台服务组件', /service|daemon|background|broker|agent/],
      ['launcher', '启动器或客户端', /launcher|client/],
      ['runtime-component', '运行环境组件', /runtime|redistributable|redist/],
      ['development-component', '开发环境组件', /sdk|devtools|developer|development/],
      ['plugin-component', '插件组件', /plugin|extension/],
      ['media-component', '媒体处理组件', /codec|decoder|encoder/],
      ['system-component', '系统驱动组件', /driver/]
    ]
    const role = roleRules.find(([, , pattern]) => pattern.test(roleText))
    if (role) {
      const detail = role[0] === 'software-update' ? '检查、下载或安装软件更新' : role[0] === 'background-service' ? '在后台提供持续运行支持' : role[0] === 'launcher' ? '启动或连接相关软件' : role[0] === 'runtime-component' ? '提供程序运行所需的基础环境' : role[0] === 'development-component' ? '支持开发、调试或构建' : role[0] === 'plugin-component' ? '扩展相关软件的功能' : role[0] === 'media-component' ? '处理音视频编解码' : '支持硬件或系统功能'
      return { purposeCategory: role[0], purposeLabel: role[1], purposeSummary: name + ' 是' + role[1] + '，通常由相关软件调用，用于' + detail + '。', purposeConfidence: 0.76 }
    }
  }
  if (matched) {
    const summary = matched.summary(name).replace(/([\u3400-\u9fff]) 是/u, '$1是')
    return {
      purposeCategory: matched.category,
      purposeLabel: matched.label,
      purposeSummary: summary,
      purposeConfidence: matched.confidence
    }
  }
  const subject = /[\u3400-\u9fff]$/u.test(name) ? name : `${name} `
  return {
    purposeCategory: 'software',
    purposeLabel: '软件',
    purposeSummary: `${subject}是已识别的软件，但仅凭本机名称和安装信息暂时无法准确判断具体用途。`,
    purposeConfidence: 0
  }
}

const { plainLanguage } = require('./plain-language')
module.exports = { describeSoftwarePurpose: input => {
  const purpose = describeSoftwarePurpose(input)
  const name = displayName(input)
  const prefix = purpose.purposeSummary.startsWith(name) ? name : ''
  return { ...purpose, purposeSummary: prefix + plainLanguage(purpose.purposeSummary.slice(prefix.length)) }
} }

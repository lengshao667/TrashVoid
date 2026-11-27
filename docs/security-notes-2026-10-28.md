# 安全现状与这轮加固（2026-10-28）

这份记录回答一个问题：一个普通用户拿到 TrashVoid 后，最坏会出什么事，哪些已经防住，哪些是我们明确接受的风险。

## 一、这轮改了什么

| 改动 | 位置 | 效果 |
| --- | --- | --- |
| 外链只允许 https | `electron/desktop-security.js` `webUrl()` | 网页链接（帮助、规则来源、AI 来源、窗口内跳转）不再跟随明文 http。卸载游戏平台的 `steam://`、打开系统存储设置的 `ms-settings:`、打开回收站的 `explorer.exe` 走各自专用路径，不受这条限制 |
| 规则不能指向整个系统区 | `electron/cleanup-rule-engine.js` `isWholeAreaTarget()` | 拒绝整块系统/用户区域：`%PROFILE%`、`%USERPROFILE%`、`%PROFILE%\AppData`（含 `Local`、`Roaming`、`LocalLow`）、`%APPDATA%`、`%LOCALAPPDATA%`、`%PROGRAMDATA%`、`%WINDIR%`、`%SYSTEMROOT%`、`%SYSTEMDRIVE%`、`%SYSTEMDRIVE%\Users`、`%PROGRAMFILES%`、`%PROGRAMFILES(X86)%`。允许的精确例外只有具体缓存位置，例如 `%LOCALAPPDATA%\Temp`、`%WINDIR%\Temp`、`%APPDATA%\Code\Cache`；已有的“敏感目录”（桌面、文档、下载、OneDrive、微信/QQ 数据）与保护前缀检查保持不变 |
| 打包后关闭 Electron 危险默认 | `scripts/after-pack-fuses.cjs`，`package.json` `build.afterPack` | `RunAsNode` 关闭（安装包不能当 node 用）、`EnableNodeOptionsEnvironmentVariable` 关闭（不认 `NODE_OPTIONS`）、`EnableNodeCliInspectArguments` 关闭（不接受调试端口）、`OnlyLoadAppFromAsar` 打开（只从 `app.asar` 加载界面代码） |
| 新手指引从 13 步减到 10 步 | `src/data/onboarding.mjs` | 首启只讲主功能：选磁盘、日常清理、文件用途、空间、磁盘监管、应用、设置、选项操作、从哪开始；搜索/回收站/更多并入“从哪开始”的入口列表 |

fuses 的实际效果已在安装版 exe 的副本上验证：翻转前 `RunAsNode/NodeOptions/Inspect` 都是 `1`，翻转后为 `0`，`OnlyLoadAppFromAsar` 为 `1`。安装包下次构建时才会带上这组开关。

交付检查里的 `verify-runtime-integrity` 也要跟着变：它原来的判据是“候选 exe 必须等于 原版 electron.exe + 当前 ASAR 完整性资源”，fuses 会再改几个字节，所以现在先把同样的 fuse 翻转应用到一个临时副本，再比对字节。判据因此收紧成“原版 electron.exe + 完整性资源 + 我们这四项 fuse 翻转”，多改或少改一个字节都会被拒。

## 二、已经做对的部分（供复核）

- **渲染层**：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，CSP `default-src 'self'; connect-src 'none'`，无 `v-html`。
- **IPC**：所有 `trashvoid:` 通道经 `guardedIpc` 包装，校验发送方是唯一窗口、主框架、同进程；文件变更类通道再套 `file-operations.run` 串行锁。
- **删除**：只走 `shell.trashItem`；删除前校验绝对路径、逐级 `lstat` 拒绝符号链接/目录联接、比对 `dev/ino/size/mtime/ctimeNs` 快照、确认在规则根内并复核 `realpath`。
- **规则包**：Ed25519 签名 + `contentSha256` + 版本区间 + revision 递增，公钥随包，私钥在 `.trashvoid-private/` 且未入库。
- **AI**：密钥必须经 `safeStorage` 加密，得不到加密能力时直接拒绝保存；发送前把本机路径替换成 `<本机路径>`，且 AI 说明不能改变本地清理权限。

## 三、明确接受的风险

1. **安装包未签名**（用户决定暂不加证书）。首次运行会有 SmartScreen 提示；无法向用户证明“这个 exe 确实来自我们”。
2. **未启用 asar 完整性校验**。`EnableEmbeddedAsarIntegrityValidation` 需要打包器把哈希写进 exe 头，electron-builder 26 没有这个步骤，所以这个 fuse 保持关闭。目前靠 `OnlyLoadAppFromAsar` 阻止松散文件加载。
3. **索引库是明文 SQLite**。位置在用户目录下，权限随 Windows 用户账户；里面只有路径、大小、时间，没有文件内容。
4. **删除前的检查与实际删除之间有几毫秒窗口**。攻击者若在这段时间替换同名文件，可能误删替换后的文件；实际利用需要已经能在本机运行代码。
5. **没有跑过 `npm audit`**。依赖数量多，若要做供应链审计应单独排期。
6. **提权只用于只读枚举**：命名管道 + 一次性 nonce + 限定根目录，不提供写能力；但提权进程本身仍以管理员身份运行。

## 四、下次要动的地方

- 拿到代码签名证书后：`build.win.signAndEditExecutable` 改回 `true`，配 `certificateFile`/`certificatePassword`，并在 `release-check` 里加“签名存在且时间戳有效”的检查。
- 若 electron-builder 后续支持 asar 完整性：打开 `EnableEmbeddedAsarIntegrityValidation` 并在打包后校验哈希。
- 依赖审计：`pnpm audit --prod` 纳入交付检查，先看高危再决定是否锁定版本。

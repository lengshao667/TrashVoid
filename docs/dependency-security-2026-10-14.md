# 依赖安全与兼容性修复

本轮属于持续成熟目标，不以某一份 audit 或测试数量代替软件整体完成。

## 已实施

原解析版本为 Vue 3.5.41、Vite 5.4.2、插件 5.1.2、构建器 24.13.3。界面库原实际版本 Element Plus 2.14.4、图标 2.3.2，本轮明确固定不变，Electron 44.7.0 不变。

固定 Vue 3.5.42、Vite 6.4.3、@vitejs/plugin-vue 5.2.4、electron-builder 26.15.0，保留既有构建/安装约定及 NSIS 未签名开发模式。对 ejs、js-yaml、source-map-js、xmldom 0.9 和 brace-expansion 1/2/5 分支只固定相同主版本内的修补版本，不把所有分支强行换成另一主版本。

`@electron/get` 的旧可选代理链通过 roarr 引入无修补版本的 sprintf-js。针对该父依赖选择维护中的 global-agent 4.1.3，保留 `bootstrap`/`initializeProxy` 和 HTTP/HTTPS/NO_PROXY 功能，没有用禁用代理来消除告警。

依据：

- [Vite 维护者 Windows 路径安全公告](https://github.com/vitejs/vite/security/advisories/GHSA-fx2h-pf6j-xcff)。
- [Vue 3.5.42 实际安全字符校验源码](https://raw.githubusercontent.com/vuejs/core/v3.5.42/packages/shared/src/domAttrConfig.ts)，包含 CR。
- [global-agent 4.1.3 原版接口说明](https://raw.githubusercontent.com/gajus/global-agent/v4.1.3/README.md)。
- [xmldom 修补说明](https://github.com/advisories/GHSA-jxjr-3g7g-3944)。

electron-builder GitHub 的 `v26.15.0` 标签请求返回 404，不据此称版本不存在；官方 npm 元数据确认版本、依赖与 Node 要求，实际下载内容/模块兼容性再核验。

## 操作边界

通过官方 npm 注册表的命令级参数安装与审计，未改全局/项目注册表配置。安装使用 `--ignore-scripts`，未运行依赖安装脚本。原 package/lock/workspace 与已验证 Electron 开发运行组件备份于 `C:\Users\qsrgu\AppData\Local\Temp\tv-deps-baseline-de8ed78aca1f4c58b1adf85570c73dd1`。原有用户源码修改保留，不做 Git 重置或推送。

## 当前证据

- 初始审计 55 项（critical 1、高 30、中 22、低 2）：`tv-dependency-audit-aMh8Sj/audit.json`。
- 主依赖修补后 24 项，critical/低为 0：`tv-dependency-audit-hwAXAr/audit.json`。
- 同主版本传递依赖修补后只剩无修补的 sprintf-js 1 项：`tv-dependency-audit-7uhAbg/audit.json`。
- 替换可选代理实现后的审计 0 项、退出码 0：`C:\Users\qsrgu\AppData\Local\Temp\tv-dependency-audit-MdU9ff\audit.json`。
- `pnpm install --frozen-lockfile --ignore-scripts --offline` 成功，验证锁文件与本地实际依赖可复现，不只看 package 声明。
- 新增 3 项依赖回归：检查实际锁图不回退脆弱版本/不再引入 sprintf-js，Vue 实际 SSR 拒绝 CR 属性名，真实构建器的 plist/EJS 往返正常，以及完整交付必须包含代理兼容检查。
- 实际 `@electron/get.initializeProxy` 独立进程兼容检查通过：HTTP 代理、HTTPS CONNECT 隧道、NO_PROXY 直连；网络请求仅到本机隔离端点，未联系真实服务。
- HTTPS 测试使用本机生成证书，仅为测试子进程添加该 CA，未关闭 TLS 验证，未修改系统证书库，未调用签名凭据；测试私钥已移除。
- 第一轮代理测试继承机器的 NO_PROXY，使 HTTPS 绕过代理，计数断言失败。第二轮遇到自签名验证失败。两轮不作为通过证据；隔离代理环境并为测试子进程添加 CA 后正确通过，输出 `tv-dependency-proxy-lI25tP`。
- Vite 6.4.3 生产构建成功；角色/键鼠/碰撞/四种尺寸/动画释放专项通过，输出 `tv-loading-runner-YEEb1z`。

已把本机代理兼容检查加入 full 发布门禁，完整流程现在多 1 项，仍不能用小游戏专项替代。最终打包与实际安装核对待唯一入口完成后补充。审计为 0 不证明所有未来漏洞、运行时路径或跨环境兼容性都不存在。

## 新构建器最后阶段兼容修复

首轮 full 35 项通过，但外层生成 Setup 后的内容核对发现旧校验器仍引用已移除的 7zip-bin，后续更新明确停止，安装版未替换。不是把失败改成通过：校验器改用构建器 26 自带 `getPath7za`，保持流式读取、大小上限及 ASAR/主程序 SHA256 比较，未执行安装器；修正后的独立内容验证通过。

旧 `signAndEditExecutable=false` 不足以阻止新构建器进入 NSIS 签名入口。该轮日志提到 signtool，实际 Authenticode 查询为未签名。现明确设置 `signExecutable=false`，维护者代码在进入签名逻辑前返回，不查找/调用签名凭据。未来显式 `dist:signed` 同时需手动覆盖该开关，本轮未执行该命令。新增第 4 项依赖回归固定此约定。

这两处工具修复改变了最终输入，必须重新完整交付，不复用首轮记录。

第二轮 full 35 项与 Setup 内容核对通过，但更新器原有“主程序等于原 Electron”的逐字节约定拒绝了构建器新加的 ASAR 完整性资源。安装版保持不变，失败没有作为交付成功证据。

兼容修复不是忽略 PE 差异或关闭完整性资源：`verify-runtime-integrity.cjs` 从原 Electron 在内存中复现唯一允许的资源添加，绑定当前 app.asar 的真实头部 SHA256，默认 ASAR 还必须逐字节等于原运行组件，然后整个预期主程序与候选逐字节相等。代码、原有资源、文件头、尾部等任何额外变化都不能通过。此核对加入两种交付配置的打包门禁、最终 Setup 后及更新前。full 现在 36 项，小游戏专项现在 8 项。

20 项针对性测试通过，包含缺少完整性资源、代码修改、完整性信息修改、文件头修改、额外尾部和截断的拒绝测试。对已生成的真实候选执行独立核对通过，但源码已修改，因此仍须全新完整验收，不能恢复旧记录直接安装。

## 已安装的本批证据

602 项后端测试、36 项 full 门禁通过，报告 `C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-t1Ril8\report.json`。最终 Setup、暂存与安装后的 101 个受控文件对应一致；主程序等于经过指定完整性资源变换的原 Electron。签名入口明确跳过，安装器未执行。更新退出码 0，`UserDataChanged=false`。

重新读取验证收据 `d4bbabec-3b6c-444d-83ac-eab554cac4d9`：源码 `d1dbae9bf73b82789542a0e6223878d5c61bf74fcc067d303a9c08290c7778d2`，已安装 ASAR `27929c777e400c12d2fae291e3a024dd52e59a994ae5a0a0a2e3185a18fb707e`，完整上一版 ASAR `d7f1e3de8f2c29dcd6a45573c6cb6c0950b3d952b1e0ebf3fe8e02f49b423d45`。更旧受管理完整备份进入回收站，未知目录和用户资料保留。

额外 12 项机器情形模拟通过（`tv-machine-profiles-31j6pH`），包括低权限、文件消失、断盘、慢盘取消和 AI 断网/超时。报告明确标记 simulationOnly，不能作为不同电脑上的真实兼容验证。全局成熟目标不完成，下一批处理已复现的共享数据重复计数。

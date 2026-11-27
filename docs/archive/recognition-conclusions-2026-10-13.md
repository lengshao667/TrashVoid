# 识别冲突修复与清理结论

## 范围

修复本地格式/身份冲突的可信度和 AI 快捷返回问题。统一离线、外部搜索和模型原生搜索的核心识别要求。解释中的建议只判断是否适合清理，不再作为操作教程。

- 格式或身份冲突优先于已验证目录线索，识别可信度不再显示为已确认。
- `licenses.json` 与 SPDX 目录组合必须接受实际文件格式核对，ZIP 容器不能直接套用许可证清单用途。
- 有冲突时不得跳过 AI 分析，仍保留隐私、无联网证据和安全边界等必要的退出条件。
- 联网必须核对资料与目标的匹配，离线不再要求依赖网页或暗示完成了联网验证。
- 保留后续句子里的无法确认、不能再生成、数据丢失和无法启动等限制，不为简短而删掉。
- 本地、自动 AI、手动 AI、大文件和重复副本说明使用清理结论。清理操作确认框和实际删除权限不变。
- AI 可让显示结论更谨慎，不能解除本地系统、应用组件和数据保护。
- 本地解释版本 9，AI 文案缓存版本 5，旧解释缓存不能直接复用为新版结果。

## 结论方式

- 不再需要时可以清理，安装包/备份/下载片段等须满足对应条件。
- 暂不建议清理，用途、风险、下载完成状态或冲突仍未确认。
- 不能直接清理，受保护组件或数据须保留，并说明具体损失或运行影响。

结论不是永久删除建议，也不是文件操作授权。是否能执行操作仍由独立本地保护和操作时的重新核对决定。

## 针对性验证

`node --test electron/recognition-consistency.test.js electron/core-explanation.test.js electron/explanation-copy.test.js electron/storage-file-context.test.js electron/ai-explainer.test.js electron/product-recognition.test.js`：74/74 通过。

新增/补强回归覆盖实际临时 ZIP 文件伪装 JSON、三种 AI 请求模式、末尾风险保留、带“仅供参考”的实质风险、模糊用途保守结论、AI 不能授权清理及不展示删除步骤。

`node scripts/verify-explanation-copy.cjs`：真实 Vue 页面、合成记录通过。新旧系统记录仅显示一次用途和清理结论，保护入口仍禁用，窄窗口和搜索页面无回退。

AI 使用注入的模拟搜索/模型接口和虚假密钥，真实外部 AI/搜索调用为 0。未修改用户 AI 密钥、配置或文件。

只读实文件页面验证 `verify-storage-explanations.cjs` 也通过，使用上轮审计已生成的三个临时样本：SQLite 伪装缓存、已识别游戏启动程序、ZIP 伪装许可证 JSON。真实 Vue 页面保留用途或冲突说明，显示保守结论，保护按钮保持禁用，960 像素宽度不截断，样本大小和修改时间不变。报告/截图目录：`C:\Users\qsrgu\AppData\Local\Temp\tv-storage-explanations-dRenTG`。

首次完整交付因补齐上述旧文案验证脚本被源码指纹检查停止，没有打包或替换安装版。完成该修改后重新启动全矩阵，不复用上一轮记录。

## 完整交付

最终通过唯一 `deliver --install-dir "D:\Download\TrashVoid"` 入口完成。558 项后端测试全部通过，34 项发布验收全部通过。NSIS 安装包未执行，内容核验匹配 98 个运行文件。更新采用完整运行目录的受控替换，安装后再次匹配 98 个文件，`Status=updated-complete`，`UserDataChanged=false`。

- 验收报告：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-6LxORs\report.json`
- 交付日志：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-delivery-run-b8c1a419586340d8abf6e643425c576c\delivery.log`
- 收据：`46f5d65c-5f0b-4803-a7d7-d3d829264f0b`，已通过 `validateReceipt` 重新核验。
- 源码指纹：`1d40c5bfd4573b0c0096ee4a16b54d8fdfd8ac6fe31e25141526b6be2390788d`
- 安装版和候选 ASAR：`728b073e2b7b99862f25e6167be5f144b1a3543be74b4dc092274ee421bfa9ec`
- 安装包 SHA256：`05f83a02b0538df11a07e7cefe74ec3b6e60e74617f13a4bb1485476ffa333ca`
- 最近完整旧版：`D:\Download\TrashVoid.previous`，ASAR `8329573f37a6051c6770e4c7bfb9d8b4d8078b135bffda820c1b3a91f3f382fb`。

当前安装版已更新，没有强制关闭 TV。只保留最新版和最近一个受管理完整旧版，更旧的受管理备份按流程移入回收站。归属不明的 `TrashVoid-build-windows-resources-20260924` 保留未动。未提交 Git、推送 GitHub、公开发布或改动 AI 服务配置。

# 清理规则桌面版交付记录

本记录对应较早的 65 条规则版本。其后已完成 68 条规则版本交付，当前状态见 `cleanup-steam-delivered-2026-10-19.md`，本记录保留作历史证据。

2026-10-19 根据用户“更新一下，再确定后续方案”的请求，使用唯一入口 `pnpm deliver --install-dir "D:\Download\TrashVoid"` 完成验收、安装包核验与受控更新。没有推送 GitHub，没有强制关闭 TV，没有对用户缓存或诊断文件执行清理。

## 已确认安装

- 当前安装目录：`D:\Download\TrashVoid`，完整旧版：`D:\Download\TrashVoid.previous`。
- 桌面快捷方式 `D:\电脑管家迁移文件\TrashVoid.lnk` 仍指向当前安装目录中的 TrashVoid.exe。
- 后台测试 710/710，失败、取消、跳过为 0。完整交付 42/42 环节通过；最终安装包、运行组件、安装后的受控内容均经核验。不是拼接旧测试报告。
- 当前 ASAR SHA256：`56c1d17a77a6f27e1e9420602a153cf79dbb71011a88e85f90b640092f8ee2f7`。
- 当前源码指纹：`0557cb25805187c5e0988d9ab2591703f93868bbddc010337c0495d9c46d959b`。
- 交付凭据：`4fcc0f6b-a298-4961-9904-bc638f954062`。交付后 validateReceipt 实际通过，安装目录的完整文件清单与凭据一致。
- 验收报告：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-7b0d60dc-38cc-440a-ad73-8c54b503dc42\report.json`。
- 最终安装包：`release/TrashVoid Setup 0.1.0.exe`。仍是未签名开发构建，没有公开发布。
- 原安装版现为完整旧版，其 ASAR 为 `66cbaf20fdc9222c2cedb56673547fe007ef39ebb34f662985d55a2ae2c1485b`。更早的受管理完整备份按回收站方式退役。更新后安装目录旁只有 TrashVoid 和 TrashVoid.previous，没有残留 stage/retired 目录。
- 更新器报告 `UserDataChanged: false`，保留配置与数据。没有自动启动一次真实全盘扫描。

## 安装包内核对

直接读取安装 ASAR，确认共 65 条内置规则，其中 CBS 历史日志 revision 1、WER 归档报告 revision 2、DISM 旧日志 revision 1、pip HTTP 缓存 revision 1 均存在，`electron/cache-file-layout.js` 也已安装，不是仅复制新规则文件到旧引擎。

当前用户的 trashvoid-app 和旧 disk-analyzer 配置目录中，均未发现 active.tvrules，不存在旧外部规则包遮盖此次内置规则的问题。只检查文件是否存在，没有打印设置或密钥正文。

## 后续方案边界

`docs/cleanup-next-stage-proposal-2026-10-19.md` 是待用户确认的提案。本轮只写方案，没有开始新增界面、继续扩展规则、操作 HiBit、申请额外管理员权限或清理用户文件。

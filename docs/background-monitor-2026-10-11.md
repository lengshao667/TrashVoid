> 2026-10-28 起托盘已移除：关闭最后一个窗口即退出，`electron/background-monitor.js` 与对应测试/验收脚本已删除。本文仅作历史记录。

# 轻量托盘后台：源码交接

状态：交接就绪。本轮源码停止写入，本聊天发起的构建/测试进程已结束；没有后台源码写入任务。本聊天未构建 dist/release 或更新安装版。

## 行为

- GUI 启动后创建系统托盘。关闭主窗口正常销毁 BrowserWindow 和原界面进程，不使用隐藏窗口假装释放内存。
- 主窗口关闭时取消该窗口的只读扫描/搜索/文件夹统计，并释放容量结果、清理清单、重复文件、大文件、文件识别等界面缓存；后台磁盘记录服务与历史数据库不被清除。
- 托盘：打开 TV、暂停/继续自动检查、彻底退出。暂停状态保存在原监控设置中，重开界面/重新运行程序保持暂停；手动检查仍可使用。
- 托盘/桌面再次打开时只创建一个新的主窗口；继续使用主窗口来源校验，旧窗口结果和操作 ID 不会获得新窗口权限。
- 再次启动发生在 GUI 初始化前时先记录唤回请求；初始化完成再打开，避免提前创建窗口或出现两个主窗口。没有外部 scanId 的只读扫描同样登记并在窗口关闭时取消；已取消/已销毁窗口的结果不会重新发布清理清单。
- 原有文件清理、恢复或卸载忙碌时禁止窗口关闭与托盘退出；退出取消后恢复正确的后台状态。彻底退出时销毁托盘并停止后台工作线程。
- 托盘创建失败回退到普通退出，不留下无入口的隐形进程。不添加开机自启、不创建 Windows 服务或计划任务。

## 本轮改动

新增：

- electron/background-monitor.js
- electron/background-monitor.test.js
- scripts/fixtures/background-monitor-main.cjs
- scripts/verify-background-monitor.cjs

修改：

- electron/main.js：托盘生命周期、窗口销毁、按 owner 释放只读缓存、关闭/退出保护。
- electron/desktop-security.js：无主窗口时再次启动唤回窗口，保留单实例与来源检查。
- electron/disk-monitor.js：全局暂停、状态读取、设置原子保存。
- electron/file-inspector.js、electron/large-file-manager.js：按原窗口释放内存中的记录，不操作磁盘文件。
- electron/disk-monitor-service.test.js：新增暂停保持及手动检查边界。
- src/views/DiskMonitorView.vue：暂停状态的一行操作提示。
- scripts/verify-disk-monitor.cjs：新增暂停状态展示检查。

没有编辑其他聊天负责的 release-check.cjs、verify-disk-monitor-ipc.cjs、disk-monitor-production-main.cjs；没有构建 dist/release、替换安装版、提交 Git 或推送。

## 内存实测

测试使用 Electron 44.7.0、真实源码界面和托盘、独立 userData、1200 个临时小文件。测试窗口不可见，数据源为隔离临时目录，不读取真实用户磁盘内容、不调用 AI。不对用户正在运行的 TV 进行关闭或结束进程。

最终通过的报告：C:/Users/qsrgu/AppData/Local/Temp/trashvoid-background-GCn6sy/report.json。

| 状态 | Windows 实际私有驻留内存采样 | Electron 私有提交内存 |
| --- | ---: | ---: |
| 界面打开 | 160.1 MB | 298.3 MB |
| 界面销毁后的后台空闲 | 120.4 MB | 219.0 MB |
| 后台检查 | 173.0 MB，一次采样，不是峰值 | 229.3 MB，50 ms 间隔采样峰值 |

Windows 驻留采样统计测试实例及其子进程，包含当时仍存在的属性辅助进程。Electron 提交统计只包含 Electron 关联进程，不能当作全部实际 RAM；两个口径不能相互混用，也不能把工作线程的 256 MB 堆保护说成整个软件的上限。

原界面 PID 在后台阶段已退出，BrowserWindow 数量为 0。仍存在 Browser、GPU、Utility 等基础进程，所以不能宣传后台几乎不占内存。百万文件/真实大型盘的内存及耗时尚未验证。

## 针对性验收

- node --test --test-concurrency=1 electron/background-monitor.test.js electron/desktop-security.test.js electron/disk-monitor.test.js electron/disk-monitor-service.test.js：33 项通过。
- node --test --test-concurrency=1 electron/file-inspector.test.js electron/large-file-manager.test.js：9 项通过。
- node scripts/verify-background-monitor.cjs：真实托盘、界面进程释放、无窗口记录、暂停/恢复、重建窗口、忙碌关闭/退出保护、再次启动唤回、彻底退出均通过；同时生成内存报告。
- node scripts/verify-disk-monitor.cjs：原页面检查及新增暂停提示，18 组检查通过。
- 最终主窗口初始化/扫描取消修复后的 background-monitor、desktop-security、file-inspector、large-file-manager 回归：24 项通过。与前述 33 项有重叠，共覆盖 42 个不同的后端测试。

后续建议：若希望进一步降低长期常驻占用，应评估独立轻量监控进程；不应直接杀掉 GPU 子进程或为节省内存改变文件安全边界。

## 交付边界

本轮只交付源码和针对性测试。统一交付负责人需要将 verify-background-monitor.cjs 纳入完整验收，并结合现有真实打包 IPC 验证完成整包检查与安装更新。此时尚未执行新的完整打包/安装验收。

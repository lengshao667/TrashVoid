# 扫描中识别文件夹：稳定性修复

## 状态与边界

源码专项修复与针对性验证已完成，未构建 dist、未打包、未更新 `D:\Download\TrashVoid`，未提交或推送 Git。当前工作区已有大量其他改动，包括尚未完成正式交付门禁的范围扫描迁移；本记录不代表它们已通过验收。

用户确认触发步骤为：完整扫描进行时，选好文件夹、开始识别后无响应。此前 Windows 已记录安装版应用挂起；没有挂起现场堆栈，不能认定已找到那次挂起的唯一原因。旧安装版隔离测试的25万条记录、20个范围产生约184ms计时延迟，只证明统计会阻塞消息处理，不是实际全盘卡死复现。

## 本次改动

- 新增 `electron/file-read-session.js`、`file-read-worker.js`，将识别及目录大小 SQL 汇总放入有内存上限的只读后台线程；不增加文件删除入口。安装软件归属、同步盘保护信息传入线程，结果不携带不可序列化的 Stats 方法。
- `unified-index.js` 的 filesystem.measure 复用后台线程，关闭记录及退出时等待线程结束；`folder-size.js` 的范围汇总复用这条路径。`scanner.js` 改用异步磁盘属性及目录存在检查，后台汇总失败不再被当作成功省略。
- `file-inspector.js` 提供15秒整体截止时间、按窗口和请求标记取消、迟到结果检查；取消后不能发布新识别记录，关闭窗口及退出等待已启动的识别读取收束。删除前的身份、权限、排除项和所属应用复核不变。
- `main.js` / `preload.js` 接入带请求标记的识别和取消通道，保留旧字符串/布尔调用兼容。选择窗口取消或所属窗口销毁后不再启动识别。
- `FileInspector.vue` 增加与现有样式一致的“取消识别”，分析期间隐藏旧结果，阻止重复提交，离开页面取消自己的请求；迟到回复不能覆盖新结果。

## 已运行的验证

1. 后端组合52项通过、0失败：识别、读取线程、索引生命周期、范围任务、共享消费者、IPC信任边界、退出屏障、索引清理。命令：

   `node --test electron/file-read-session.test.js electron/file-inspector.test.js electron/unified-index.test.js electron/unified-consumers.test.js electron/scoped-runtime.test.js electron/desktop-security.test.js electron/quit-barrier.test.js electron/indexed-cleanup.test.js`

2. 随后完善读取线程终止异常传播后，读取/识别/容量说明组合15项通过、0失败：

   `node --test electron/file-read-session.test.js electron/file-inspector.test.js electron/capacity-measurement.test.js`

   两轮有重叠，不相加称为67个独立用例。测试使用自建样本；没有清理真实用户文件。

3. `node scripts/verify-inspector-delete.cjs`：14项界面检查通过。保留原有删除确认、受保护项目及失败反馈检查，新增取消、防重复提交、旧结果隐藏、迟到结果隔离、超时恢复和页面卸载取消。

   最终输出：`C:\Users\qsrgu\AppData\Local\Temp\tv-inspector-delete-gpX40r`。其中“超时恢复”为模拟后台错误的真实组件交互，不是等待真实故障磁盘；后台真实阻塞/超时另由线程测试覆盖。

4. 主进程、preload、后台线程语法检查及本次相关差异空白检查通过。界面检查通过 Vite 加载真实组件，未进行发布构建。

## 尚未验证及建议

- 没有在真实用户磁盘上重新制造挂起，没有本次新修复的正式 Electron IPC/打包后运行验证，不宣称所有卡死已经消失。
- 没有运行当前整个脏工作区的最新完整交付矩阵。其他 AI/列表识别路径没有在本次额外改为后台入口。
- 安装版仍是此前版本。建议由唯一交付负责人在范围迁移和正式门禁完成后纳入本修复，使用唯一交付入口验证并更新；若要先修现有安装版，另行准备与其源码基线对应的独立候选，不能手动替换 ASAR 或用小游戏专项门禁绕过后端验收。

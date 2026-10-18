# 文件大小与实际占用

在独立生成的 NTFS 稀疏样本 `tv-sparse-size-OKShZ8` 复现：文件大小及 scanCapacity.bytes 均为 67108864 字节，但 fsutil 返回的实际分配范围仅 65536 字节。没有操作用户文件。扫描器的 measurement 已明确为 logical-file-bytes-hardlinks-deduplicated，问题是目录表头仍称“占用空间”，且关键说明藏在折叠详情。

修复仅涉及表述：汇总改为“文件大小合计”，目录列改为“文件大小”，结果区直接说明按文件大小统计、不等于实际占用。Windows 已用/剩余数字继续来自原磁盘接口，没有用逻辑大小替换或新增全盘物理探测。保留共享文件去重、取消、部分结果和所有删除保护。

[微软说明](https://learn.microsoft.com/en-us/windows/win32/fileio/obtaining-the-size-of-a-sparse-file) 区分文件总长度和实际分配大小。当前没有宣称目录统计已测量物理占用，也不把文件大小作为能释放的空间。

新增两项回归：真实 Windows 稀疏文件的总长度/分配范围/逻辑统计，以及界面明确标注。16 项相关测试通过，无跳过；实际 Vue 页面添加了汇总、说明及表头断言并通过。完整交付证据待补充，不使用上一批收据证明新源码已安装。

## 已安装证据

607 项后端测试和 36 项 full 检查全通过，没有跳过。报告 `C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-zR9NuM\report.json`，收据 `27b852b6-672f-4c99-abf7-48ea4cb2ce96` 已重新读取验证。源码 `9641b953c2ec66bc807ee88fe87422b71a6c297adf16882345fe581b55666b05`，已安装 ASAR `6eab7a4c6d7201680bcc25876c178c1804975e2d31c75ce4f3ebae96e9eb7437`。

Setup、完整运行组件、暂存和安装后的 101 个受控文件核对一致，`UserDataChanged=false`。完整上一版 ASAR `e621e5f830cea3ce3fee066f9f1f197a38d96fae5359e5ccabd5c44c402c0d6f` 保留，更旧受管理备份移入回收站，未知文件未清理。

此批没有新增物理占用接口，也没有宣称压缩文件/稀疏文件的实际分配量已全面实现或跨机验证。后续仍需检查其他入口的统计口径一致性和真实识别样本，整体目标保持 active。

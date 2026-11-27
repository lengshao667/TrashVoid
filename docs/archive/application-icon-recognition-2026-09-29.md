# 应用图标来源改良

按应用身份逐层查找图标，适用于其他 Windows 电脑，不按本机软件名硬编码：

1. 优先读取安装登记的 DisplayIcon、明确的可执行文件或快捷方式；可识别 DLL、ICO、PNG 和带资源编号的路径。安装登记没有图标时，仅在其明确的安装目录中有限查找名称匹配的程序图标。
2. Windows 应用包读取清单中的图标路径及缩放尺寸变体，并在所属包的 Assets 目录中查找官方图标文件。
3. 若文件路径不可读，通过 Windows AppsFolder 的应用身份取得系统显示的图标。桌面软件只有在开始菜单目标路径与明确安装位置唯一对应时才使用该来源。
4. MSI 软件可从 Windows Installer 的 ProductIcon 属性读取与产品编号对应的图标。所有来源都无法确认时保留首字母，不借用其他软件的标志。

Shell 图标读取在独立的 Windows PowerShell 进程中进行，界面线程不会直接执行图标提取。提取的图片保留透明背景，UI 加载失败时退回首字母。

在本机使用当前可读取应用清单做只读诊断，218 个应用条目中 182 个取得图像：安装登记 70/96、应用包 100/110、桌面线索 11/11、便携软件 1/1。其余条目没有可用的图标文件或可核实的系统应用图标。这个计数随机器、安装状态和权限变化，不是对所有软件的识别率保证。

依据：[Windows 应用包图标清单](https://learn.microsoft.com/en-us/uwp/schemas/appxpackage/uapmanifestschema/element-uap-visualelements)、[缩放资源命名](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/mrtcore/images-tailored-for-scale-theme-contrast)、[Shell 图标接口](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ishellitemimagefactory-getimage)、[Windows Installer ProductIcon](https://learn.microsoft.com/en-us/windows/win32/api/msi/nf-msi-msigetproductinfoexw)。

Windows x64 安装版已更新，并核对 72 个打包文件与源码一致。SHA-256：`FC69EEB9BF9FA24602CC886184B73CC1B5F2662598C098EFBDB96E835B8D4825`。

更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-before-shell-icon-8622c60ebd964d08801fee909510064e\app.asar`。临时目录备份可能被系统清理，不作为长期备份。

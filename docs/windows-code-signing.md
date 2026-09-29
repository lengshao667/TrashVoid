# Windows 正式签名构建

正式发布需要受信任的 Windows 代码签名证书。自签名证书只能用于内部测试，不能解决普通用户遇到的 SmartScreen 信任问题。

## 本机签名

在当前 PowerShell 会话中设置证书，不要把证书或密码写入仓库：

```powershell
$env:CSC_LINK = 'D:\Certificates\trashvoid-release.pfx'
$env:CSC_KEY_PASSWORD = '证书密码'
pnpm dist:signed
```

`dist:signed` 会启用 `forceCodeSigning`。证书缺失、密码错误或签名失败时，构建会失败，不会生成可误发布的未签名正式包。

普通 `pnpm dist` 保持无签名开发构建，不会加载签名工具。当前电脑若提示无法创建 winCodeSign 内的符号链接，需要在受控的发布电脑或 CI 中启用 Windows 开发者模式，或使用具备“创建符号链接”权限的构建环境；不要为此关闭系统安全保护。

## 验证签名

```powershell
pnpm verify:signature -- "release\TrashVoid Setup 0.1.0.exe"
pnpm verify:signature -- "release\win-unpacked\TrashVoid.exe"
```

只有输出 `Status: Valid` 才能作为正式发布包。证书主题、签发者、有效期和指纹也会一并显示。

## GitHub Actions

如需在 GitHub Actions 签名，应把 PFX 的 Base64 内容与密码分别保存为 GitHub Actions Secrets，再在临时目录恢复证书并设置 `CSC_LINK`、`CSC_KEY_PASSWORD`。不要把 PFX、Base64 内容或密码提交到仓库。

# GHCP AppMod 文件夹识别

把 GitHub Copilot App Modernization 加入跨机器共享的文件夹知识规则，按公开工具名称与目录组件匹配，不绑定本机用户名或完整个人路径：

- `.ghcp-appmod`：Copilot 应用现代化工具的本机工作目录。
- `app-modernization-for-typescript`：JavaScript/TypeScript Modernizer 工作目录。
- 该工具目录中的 `logs`：运行诊断日志文件夹。

三层说明均标为开发工具工作数据并建议保留。AI 的本地说明沿用同一用途识别，不会把它归成普通缓存或无关应用数据。

本机只读取该目录结构和文件名；未读取日志正文。当前样例解析得到 `development-data`、`GitHub Copilot 应用现代化`，并带保留标记。没有添加对用户目录内容的云端检索。

验证构建得到的应用包 SHA-256：`9789CC496BD7C76A6835B6BD016143CE6191FAAA839E7C24D599C1960596BFE2`，包内72个源码/资源文件与构建来源核对一致。安装版待 TV 退出后替换。

依据：[Microsoft GitHub Copilot JavaScript/TypeScript Modernizer FAQ](https://learn.microsoft.com/en-us/azure/developer/github-copilot-app-modernization/javascript-typescript-faq)，其中记录了 `%USERPROFILE%\.ghcp-appmod\app-modernization-for-typescript\logs` 诊断目录。

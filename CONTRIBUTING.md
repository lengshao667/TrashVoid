# 参与贡献（Contributing）

欢迎为 **TrashVoid** 提交问题反馈、清理规则建议或代码改进！在动手前，请先花一分钟了解本项目的协作方式和安全要求。

## 反馈 Bug 与建议

- **反馈 Bug**：请使用 [Bug 报告模板](.github/ISSUE_TEMPLATE/bug_report.yml)，注明 Windows 版本、TrashVoid 版本和复现步骤。
- **功能建议**：请使用 [功能建议模板](.github/ISSUE_TEMPLATE/feature_request.yml)，说明使用场景与预期体验。
- **补充清理规则**：请使用 [清理规则建议模板](.github/ISSUE_TEMPLATE/rule_suggestion.yml)，提供软件名、缓存路径及可重建的公开依据。
- **安全漏洞**：涉及误删风险、越权或隐私泄露的问题，请按 [SECURITY.md](SECURITY.md) 私密上报，勿在公开 Issue 披露细节。

## 本地开发环境

### 环境准备
- Windows 10 / 11（x64）
- Node.js 22+
- pnpm 10+

### 常用命令

```bash
pnpm install        # 安装依赖
pnpm dev            # 浏览器预览 UI（无系统权限，使用模拟数据）
pnpm start          # 启动完整 Electron 桌面开发版
pnpm test           # 运行全部后端单元测试
pnpm build          # 构建前端生产产物
pnpm deliver        # 运行完整验收并生成未签名开发安装包
```

## 修改清理规则的额外要求

所有对 `electron/rules/*.json` 的新增或改动都必须满足 [electron/rules/README.md](electron/rules/README.md) 的准入标准：

1. 严禁把个人资料、聊天记录、登录态、Cookie、存档、项目文件或关键系统目录纳入清理范围。
2. 提供正反测试样本（`samples.positive` / `samples.negative`）及公开来源链接（HTTPS）。
3. 修改已有规则时必须递增 `revision` 字段。
4. 本地运行 `pnpm test` 确认全部规则、重叠与安全边界测试通过。

## 提交 Pull Request

1. Fork 本仓库并从 `main` 创建功能分支（如 `feat/xxx` 或 `fix/xxx`）。
2. 保持改动聚焦，附带必要的单元测试或验证说明。
3. 提交前确保 `pnpm test` 与 `pnpm build` 均通过，且未带入临时目录、个人路径或密钥信息。
4. 在 PR 描述中简要说明改动背景、影响范围与本地验证方式。

提交的代码将以本项目相同的 [GPL-3.0 协议](LICENSE) 发布。

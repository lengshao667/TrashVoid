# TrashVoid

TrashVoid 是面向普通 Windows 用户的磁盘清理助手。它会用生活化语言说明文件用途和删除影响，并把低风险缓存、需确认内容和禁止清理内容分开显示。

## 已实现功能

- 真实磁盘扫描与进度反馈，支持取消、缓存结果和“仅展示部分结果”提示。
- 空间总览按系统、软件、文件夹和临时文件分类，所有可操作项目显示大小与位置。
- 58 条声明式清理规则，覆盖 Windows、主流浏览器、图形驱动和部分桌面软件缓存。
- 规则版本、来源、测试范围、正反样本、保留期、软件进程和系统服务门禁。
- 清理前重新验证真实路径，阻止路径越界、符号链接、目录联接和敏感数据目录。
- 普通清理只移入回收站，并显示逐项进度、成功、跳过和失败原因。
- 持久忽略清单，扫描、手动清理和定期清理统一生效。
- 重复文件、软件管理、卸载残留、大文件、回收站保留期、内存占用和报告导出。
- Ed25519 签名规则更新，应用前展示差异并支持回滚。

聊天记录、密码、登录状态、浏览历史、网页存储、项目、插件、游戏存档、软件配置、OneDrive 占位文件及关键 Windows 目录不会进入清理规则。

## 技术栈

Electron 28、Vue 3、Vite 和 Element Plus。桌面版使用 Electron 主进程中的真实扫描与清理引擎；普通浏览器运行 `pnpm dev` 时只提供无系统权限的界面预览数据，Electron 环境不会回退到演示数据。

## 开发与验证

```bash
pnpm install
pnpm dev
pnpm start
node --test electron/*.test.js
pnpm dist
```

- `pnpm dev`：浏览器界面预览。
- `pnpm start`：启动 Electron 桌面开发版。
- `node --test electron/*.test.js`：运行扫描、清理、安全规则和签名更新测试。
- `pnpm dist`：在 `release/` 生成 Windows 安装包和免安装目录。

清理规则的准入、安全边界和签名更新流程见 [`electron/rules/README.md`](electron/rules/README.md)。

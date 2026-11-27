<p align="center">
  <img src="src/assets/trashvoid-black-hole-gradient.png" width="120" alt="TrashVoid Icon" />
</p>

<h1 align="center">TrashVoid</h1>

<p align="center">
  面向 Windows 的克制、安全、可视化磁盘清理与空间管理助手
</p>

<p align="center">
  <a href="https://github.com/lengshao667/TrashVoid/releases/latest">
    <img src="https://img.shields.io/github/v/release/lengshao667/TrashVoid?label=Release" alt="Latest Release" />
  </a>
  <a href="https://github.com/lengshao667/TrashVoid/actions/workflows/ci.yml">
    <img src="https://github.com/lengshao667/TrashVoid/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue.svg" alt="License: GPL-3.0" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D4.svg" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Electron-44.9-47848F.svg" alt="Electron 44.9" />
  <img src="https://img.shields.io/badge/Vue-3.5-42B883.svg" alt="Vue 3.5" />
</p>

---

**TrashVoid（简称 TV）** 是一款专为普通 Windows 用户打造的桌面磁盘清理与空间管理工具。相比传统“一键猛清”的激进清理工具，TrashVoid 坚持**安全边界优先、白话解释用途、清理前必经确认**的设计原则——让你看得懂自己在删什么，放心释放 C 盘与硬盘空间。

## 核心特性

### 🧹 克制精准的日常清理
- **只清真正适合日常清理的缓存**：基于声明式规则引擎覆盖 Windows、主流浏览器、办公与开发/影音软件缓存；自动排除重建代价高（如 GPU/游戏着色器、IDE 索引字节码）或仅用于排错的诊断日志。
- **同软件自动合组**：同一软件的多条缓存规则会自动合并为一条可展开分组，既清爽又能随时展开核对明细。
- **灵活可控**：支持单条查看所在位置、识别用途、加入持久忽略项（跨扫描与定时审查统一生效）；普通清理默认移入回收站，也支持按需彻底清理。

### 🤖 安全可控的 AI 助手联动（可选）
- **文件识别**：遇到不认识的文件或目录时，可先看本地结构化说明，再按需调用已配置的 AI 助手，用白话解释文件用途与删除影响。仅发送裁剪脱敏后的特征信息，不上传文件正文或目录清单。
- **AI 发现更多缓存**：在日常清理中通过四层安全门禁辅助补充未覆盖的软件缓存——仅扫描 `%APPDATA%` / `%LOCALAPPDATA%` 下的标准缓存目录、本地只读预筛并排除含个人文件的目录、发给 AI 前隐去用户名与具体文件名、严格按本地候选 ID 匹配（禁止 AI 编造路径），新增规则统一归入「可选」并保留 24 小时修改保护期。

### 📦 应用管理与卸载残留
- 按磁盘、体积或名称快速排查大体积应用，支持一键跳转位置或调用系统卸载。
- 独立「卸载残留」视图用于核对软件卸载后留下的残留目录，确认后再清理。

### 📊 空间分析、磁盘监管与实用工具
- **空间分析**：目录空间分布统计、大文件排查，以及先按大小与首尾片段初筛、再全量核验的重复文件清理。
- **文件搜索与回收站**：基于统一磁盘记录快速按名称、路径或大小检索文件和应用；内置回收站恢复与清空管理。
- **磁盘监管**：支持手动或定时记录磁盘快照，直观对比两次检查之间哪些目录悄悄变大了。
- **更多实用功能**：
  - **开机启动项**：同步 Windows 任务管理器状态，安全开关启动项并定位原程序。
  - **冷门技巧**：分 **Windows 系统 / 常用软件（微信、QQ）/ Steam 游戏** 三大板块整理纯官方、无需命令行的腾空间指南。
  - **等待小游戏**：扫描或加载过程中提供可随时开关的黑洞小人跑酷小游戏。

## 安全与隐私边界

TrashVoid 在架构层强制执行以下底线（详见 [SECURITY.md](SECURITY.md) 与 [清理规则规范](electron/rules/README.md)）：

- **绝不触碰个人与关键数据**：聊天记录、密码、登录状态、Cookie、浏览历史、网页存储、项目代码、游戏存档、软件配置、OneDrive 占位文件与关键 Windows 系统目录均禁止进入清理规则。
- **清理前二次核验**：正式清理前重新校验真实路径、修改时间（保留期）、目标软件进程与相关系统服务，阻止路径越界、符号链接和目录联接跳转。
- **AI 权限最小化**：AI 仅负责辅助解释或从本地预筛候选中归类，无法绕过本地保护或直接执行删除。
- **签名规则包**：支持 Ed25519 公钥验签的规则更新，应用前展示差异并支持回滚。

## 下载与安装

1. 前往本仓库右侧 [Releases](https://github.com/lengshao667/TrashVoid/releases) 页面下载最新的 Windows 安装包（`TrashVoid Setup *.exe`）。
2. 双击安装程序，按向导选择安装目录即可使用。

> **关于 Windows SmartScreen 提示**：TrashVoid 目前为个人开源未购买商业代码签名证书的构建版本，首次运行安装包时 Windows 可能会弹出“已保护你的电脑”提示。建议核对 Release 页面附带的 `SHA256` 校验值，或直接按下方步骤从源码自行构建。

## 从源码运行与构建

### 环境要求
- Windows 10 / 11（x64）
- [Node.js](https://nodejs.org/) 22+
- [pnpm](https://pnpm.io/) 10+

### 常用命令

```bash
# 安装依赖
pnpm install

# 启动浏览器界面预览（不含本地系统权限）
pnpm dev

# 启动 Electron 桌面开发版
pnpm start

# 运行后端单元测试（扫描、识别、清理、安全边界、监管等）
pnpm test

# 构建前端静态资源
pnpm build

# 完整验收、构建、打包并核验安装包（生成未签名开发安装包，不自动安装）
pnpm deliver
```

## 技术栈

- **桌面壳与引擎**：Electron 44.9、Node.js Worker Threads、原生 C# / PowerShell 辅助组件
- **前端界面**：Vue 3.5、Vite 6、Element Plus

## 文档索引

- [安全策略与漏洞反馈](SECURITY.md)
- [清理规则准入与签名更新规范](electron/rules/README.md)
- [更新日志](CHANGELOG.md)
- [参与贡献指南](CONTRIBUTING.md)
- [项目文档目录](docs/README.md)

## 开源协议

本项目基于 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源。你可以自由使用、学习、修改与分发本软件；如果你基于本项目修改并对外发布衍生版本，同样需要以 GPL-3.0 协议开放源代码并保留版权声明。

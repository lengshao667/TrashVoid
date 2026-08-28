# TrashVoid

磁盘清理助手原型：面向普通用户的极简向导，用大白话解释每个清理项，先认识、再确认、最后回收站兜底。

## 功能

- 首页：认识清理流程，进入体检或进阶模式
- 选盘扫描：默认 C 盘，可切换 D/E 盘
- 空间总览：系统 / 应用 / 我的文件 / 临时垃圾 四类占用
- 清理清单：放心删（默认展开）、看清楚再删（可展开）、绝对不能删（只读）
- 清理结果：TrashVoid 黑洞吉祥物吞噬动画，可恢复回收站
- 进阶模式：重复文件、软件卸载搬家、残留清理、全局大文件、报告导出、定期清理、AI 解释开关

## 技术栈

Electron 28 + Vue 3 + Vite + Element Plus，纯前端原型，数据来自 `src/data/mock.js`，后续接入真实扫描与清理引擎。

## 运行

```bash
pnpm install
pnpm dev        # 浏览器预览：http://127.0.0.1:5173
pnpm start      # Electron 桌面版
pnpm build      # 打包渲染层到 dist/
```

> 注意：当前环境 pnpm 安装有 TTY 限制时，可改用 `node node_modules/vite/bin/vite.js` 直接运行 Vite。
# 识别边界修复与 AI 配置

## 已完成

- 自动 AI 授权增加版本和配置范围校验。旧授权不自动包含路径结构；模型、密钥和搜索配置仍保留，重新开启时再次确认。
- 路径结构只保留公开名单中的目录词。登记过的私人英文、中文安装目录也遮盖；软件名、说明及其他发送字段不能夹带本机路径。
- 安装索引只接受已验证的登记来源，不把快捷方式、图标目录或容量目录当作安装证据。共享目录保留冲突，不选择“第一个软件”。
- 旧请求不能覆盖新清单，基础清单不能覆盖同一版本的详细清单。刷新和卸载使索引失效；容量线程接收本次取得的清单。
- 更具体的游戏安装位置可优先于上层启动器名称；精确的人工规则和系统保护继续优先。Windows 目录里的第三方应用不等于系统组件。
- 自动说明保留具体文件作用、推测依据及“不确定”的说明，不再只截取第一句软件介绍。没有方向性依据时允许明确说暂时无法确认。
- AI 设置不预选固定模型。可以填写任意兼容服务的 API 地址、密钥及模型 ID；原有配置不自动替换。
- 免费 GLM 只提供可编辑的示例。百炼原生联网、Tavily 和 Brave 均保留，增加各自的官方链接及配置步骤。
- 删除重复的设置页大块介绍，保留白底、蓝色按钮和统一正文大小；免费模型与搜索收费分开说明。

## 接入边界

通用方式使用 OpenAI 兼容的 Chat Completions 格式。地址支持服务商的 Base URL 或完整 `/chat/completions` 地址；模型名称可手填。只有专有协议而不提供兼容入口的 API 不能直接混用，本轮未增加其他专有协议适配器。

百炼保留现有北京地域原生接口及联网参数，不把已有模型改成 GLM。使用其他地域的密钥时须按官方接入规则处理，不能混用。

## 官方配置来源

核对日期：2026-10-07。免费额度、限速和收费规则由服务商决定，不承诺永久免费或无限调用。

- GLM-4.7-Flash：模型 `glm-4.7-flash`；地址 `https://open.bigmodel.cn/api/paas/v4`。
  - [官方免费模型列表](https://docs.bigmodel.cn/cn/guide/start/model-overview)
  - [创建 API Key](https://bigmodel.cn/usercenter/proj-mgmt/apikeys)
  - [官方兼容接口教程](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)
- 百炼：[密钥教程](https://help.aliyun.com/zh/model-studio/get-api-key)、[联网教程](https://help.aliyun.com/zh/model-studio/web-search)。
- Tavily：[控制台](https://app.tavily.com/)、[官方教程](https://docs.tavily.com/documentation/quickstart)。
- Brave Search：[控制台](https://api-dashboard.search.brave.com/)、[官方教程](https://api-dashboard.search.brave.com/documentation/guides/authentication)。

## 验证

- `npm test`：357 项通过，0 失败；比本次修改前增加 18 个边界用例。
- `npm run build`：通过。现有依赖弃用和体积提示仍存在，未扩大为无关依赖升级。
- `scripts/verify-ai-flow.cjs`：16 项通过，使用本机模拟 HTTP 服务，非真实模型推理。
- `scripts/verify-ai-settings.cjs`：9 项通过，覆盖自由模型填写、官方教程、独立搜索密钥、原生联网、窄窗口、配置保留及旧授权提示。
- 安装包与源码逐项校验：80 个文件一致；测试文件未打入程序包。
- 真实打包主进程和 preload 的隔离验证：保留/恢复、删除和卸载拒绝、无效及过期凭证、测试文件未改变，全部通过。

所有模型和搜索验证使用模拟接口，没有调用真实收费服务，没有修改用户保存的 AI 配置或密钥。安装版本保留新版和最近一个旧版备份；不清理源码、Git 历史及无关文件夹。

后续可增加用户主动点击的“读取服务可用模型”功能，以减少模型 ID 填错；仍保留手动填写，不自动调用收费模型。

## 安装交付

安装版已更新：`D:\Download\TrashVoid\resources\app.asar`。

新版 SHA256：`98ECB37F9240FE80501832AE5E2F72ABFCC07CB666279AF7A9E9084AD7E28E40`。

最近一个旧版：`app.asar.backup-20261007-205755-690`，SHA256 为 `AD035C218EFF6F4280D317B41F15926C9033E7535406C79240F31AF86C64D260`。

按两版保留规则，删除了更早的 `app.asar.backup-20261007-021403-931`；这份更早的备份不再能直接恢复，上一版仍可用于回退。未清理其他文件夹，也未提交或推送 Git。

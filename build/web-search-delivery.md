# DeepSeek 联网搜索接入

> 后续真实诊断更正：旧版的“内置搜索已可用”仅由模拟响应验证，结论不成立。2026-09-14 的真实 DeepSeek 请求虽返回 HTTP 200，但只有 message，没有 web_search_call 或来源。旧入口现已撤下，采用单独配置 Tavily/Brave 的流程；用户目前没有搜索密钥，真实检索尚未启用。详见 search-settings-qa/交付说明.md。

日期：2026-09-14

## 实现

- DeepSeek 默认通道改为 Responses API：请求携带 `tools: [{ type: "web_search" }]` 与强制 `tool_choice`，由 DeepSeek 先搜索公开资料，再生成文件用途解释。
- 兼容接口切换为 DeepSeek 内置搜索时，不需要额外搜索 API Key；当前首页仍只显示一句核心说明，不展示搜索过程和判断依据。
- 设置中增加搜索来源：DeepSeek 内置搜索、Tavily 备用、Brave Search 备用、关闭联网搜索。Tavily/Brave 只有在用户主动选择并填写对应 Key 后使用。
- 备用搜索只发送脱敏后的公开线索：软件名称、用途类别、公开格式和本地用途类别；不发送完整路径、个人文件名、文件正文或原始文件头。
- 搜索摘要作为不可信资料交给 DeepSeek，明确禁止执行摘要中的指令；结果限5条、摘要限1000字符、仅接受 HTTPS 来源。
- 旧版已开启的 AI 不会静默获得联网搜索授权：旧设置需要用户重新打开 AI 开关确认。
- 本地清理规则、风险等级和删除权限不受联网结果影响。

## 验证

- 自动化测试：136项通过，1项跨盘条件测试跳过，0失败。
- 新增测试覆盖：Responses `/responses` 地址转换、强制 web_search、搜索结果解析、Tavily/Brave 结果清洗、查询脱敏、旧设置重新授权。
- AI 模拟 HTTP/界面验证通过16项；确认搜索模式请求与本地兼容测试请求分开。
- 未调用用户 DeepSeek API，未消耗额度；未删除任何真实文件。

## 桌面部署

- 安装包：D:\Download\TrashVoid\resources\app.asar
- SHA256：D20EADA9F08629C2E104DEED68D2E5A85F51A04BEA00019AB6C1DDFF5EA666FE
- 旧版备份：D:\Download\TrashVoid\resources\app.asar.before-web-search-20260914-182105
- 更新前后 AI 设置文件哈希一致，原 API 地址、模型和加密密钥未改动。
- 桌面版已启动，4个进程响应正常，窗口标题为 TrashVoid。

首次使用：在设置中确认 API 地址和模型，保存后打开“AI 解释”开关；搜索来源选择“DeepSeek 内置联网搜索”即可，不需要另填搜索 Key。

export const GLM_RECOMMENDATION = {
  provider: 'compatible', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash',
  name: 'GLM-4.7-Flash', checkedAt: '2026-10-07',
  links: [
    { label: '创建智谱 API Key', url: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys' },
    { label: '官方接入教程', url: 'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction' },
    { label: '官方免费模型说明', url: 'https://docs.bigmodel.cn/cn/guide/start/model-overview' }
  ],
  steps: ['登录智谱开放平台，在 API Keys 页面创建并复制密钥。',
    '点击“填入免费 GLM 示例”，再把密钥粘贴到下面。',
    '先保存，再测试连接；连接正常后，按需开启 AI 解释。'],
  note: '官方当前将 GLM-4.7-Flash 列为免费文本模型。免费不等于无限次数；可用额度、限速和后续价格以官方为准。联网搜索另算。'
}

export const QWEN_GUIDE = {
  links: [
    { label: '百炼控制台', url: 'https://bailian.console.aliyun.com/' },
    { label: '官方密钥教程', url: 'https://help.aliyun.com/zh/model-studio/get-api-key' },
    { label: '官方联网搜索说明', url: 'https://help.aliyun.com/zh/model-studio/web-search' }
  ],
  steps: ['登录阿里云百炼，选择北京地域，开通模型服务并创建 API Key。',
    '把密钥粘贴到下面，填写该地域支持联网搜索的模型名称；例如 qwen-plus，也可以保留自己已有的模型。',
    '使用默认业务空间时，空间 ID 通常留空；非默认空间按官方说明填写。保存后测试，应看到“已返回联网来源”。'],
  note: '保留原有百炼联网方式，不需要 Tavily 或 Brave 的密钥。不要混用其他地域的密钥；模型和搜索是否收费，以百炼当前规则为准。'
}

export const SEARCH_GUIDES = {
  tavily: {
    links: [{ label: '获取 Tavily 密钥', url: 'https://app.tavily.com/' },
      { label: 'Tavily 官方教程', url: 'https://docs.tavily.com/documentation/quickstart' }],
    steps: ['登录 Tavily 控制台，在 API Keys 中复制密钥。', '在这里选择 Tavily，粘贴密钥，保存搜索设置。', '点击“测试联网搜索”；返回网页结果后，再开启 AI 解释。']
  },
  brave: {
    links: [{ label: '获取 Brave Search 密钥', url: 'https://api-dashboard.search.brave.com/' },
      { label: 'Brave 官方教程', url: 'https://api-dashboard.search.brave.com/documentation/guides/authentication' }],
    steps: ['登录 Brave Search API 控制台，按官方要求开通搜索套餐并创建 API Key。', '在这里选择 Brave Search，粘贴搜索密钥，保存搜索设置。', '点击“测试联网搜索”；返回网页结果后，再开启 AI 解释。']
  }
}

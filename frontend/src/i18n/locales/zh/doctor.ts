export default {
  modelDoctor: {
    title: '模型体检',
    subtitle: '用自己的 API Key 检查接口背后的模型与协议行为，费用按正常用量从余额扣除',
    apiKey: 'API Key',
    apiKeyPlaceholder: '粘贴你自己的 sk- 密钥',
    apiKeyHint: '密钥只保存在当前页面内存里，刷新即失效；请求走本平台网关，正常计费。',
    model: '检测模型',
    modelPlaceholder: '选择要检测的模型',
    tabs: {
      fingerprint: '指纹检测',
      basic: '基本测试'
    },
    fingerprint: {
      desc: '让模型凭直觉列出一串数字，用参考库比对数字分布，判断接口背后到底是哪个模型。每次 3 道题。',
      run: '开始指纹检测',
      running: '检测中（约 1-3 分钟）…',
      bank: '参考库版本：{time}',
      decision: '结论',
      decisionScored: '已匹配',
      decisionPartial: '部分匹配',
      decisionUnscorable: '无法判定',
      decisionNotModel: '疑似不是模型回复',
      prediction: '最可能：{model}',
      family: '家族：{family}',
      probability: '置信度 {value}%',
      candidates: '候选模型',
      colModel: '模型',
      colFamily: '家族',
      colScore: '匹配分',
      samples: '本次题目',
      colChallenge: '题目',
      colNumbers: '数字个数',
      colLatency: '耗时',
      colTokens: 'Tokens',
      sampleError: '该题失败',
      empty: '还没有检测结果'
    },
    basic: {
      desc: '对我们自己的接口做 9 项体检：协议、响应结构、模型回显、响应头、流式、输出控制、上下文记忆、系统指令、工具调用。',
      run: '开始体检',
      running: '体检中（约 20-60 秒）…',
      summary: '通过 {passed} · 警告 {warning} · 失败 {failed}',
      empty: '还没有体检结果'
    },
    error: '执行失败：{message}'
  }
}

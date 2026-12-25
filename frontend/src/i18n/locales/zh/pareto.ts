export default {
  pareto: {
    title: '性价比曲线',
    subtitle: '{count} 个在售模型 · 指数更新于 {date}',
    backToPlaza: '返回模型广场',
    view: {
      all: '全部',
      official: '只看官方价',
      site: '只看本站价'
    },
    axis: {
      price: '价格（USD / 1M tokens，输入 + 输出）',
      index: '智力指数',
      group: '分组'
    },
    legend: {
      official: '官方价',
      site: '本站价',
      frontierOfficial: '官方前沿',
      frontierSite: '本站前沿'
    },
    spotlight: {
      best: '前沿最强',
      bestNote: '智力指数 {index}',
      value: '高分档里最便宜',
      valueNote: '智力指数 {index} · {price} / 1M tokens',
      saving: '与官方的价差',
      savingNote: '本站价是官方价的 {pct}%'
    },
    list: {
      title: '按智力指数排序',
      subtitle: '指数 / 本站价',
      empty: '暂无可排序的数据'
    },
    state: {
      loading: '正在加载模型价格…',
      error: '模型价格加载失败，请稍后重试',
      retry: '重试',
      empty: '没有可绘制的数据（缺少智力指数或价格）'
    },
    note: {
      source: '价格取平台模型广场的实收价（已含分组/专属倍率），官方价取 LiteLLM 目录价，智力指数取 Artificial Analysis 快照。',
      missingPrice: '{count} 个模型按次计费（生图/视频），没有可比的价格轴，未画入曲线',
      missingIndex: '{count} 个在售模型还没有智力指数，未画入曲线',
      missingList: '查看名单'
    }
  }
}

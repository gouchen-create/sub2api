export default {
  pareto: {
    title: '性价比曲线',
    subtitle: '{count} 个在售模型 · 指数更新于 {date}',
    backToPlaza: '返回模型广场',
    view: {
      all: '全部',
      official: '只看官方',
      site: '只看本站'
    },
    level: {
      top: '仅最高等级',
      all: '全部等级'
    },
    metric: {
      task: '单任务成本',
      token: 'token 价格'
    },
    picker: {
      all: '全部模型',
      selected: '已选 {count} 个',
      selectAll: '全选',
      clearAll: '清空',
      search: '搜索模型'
    },
    axis: {
      priceTask: '跑一次智能测试要花多少钱（美元，对数轴）',
      priceToken: '价格（USD / 1M tokens，输入 + 输出）',
      index: '智力分',
      group: '分组',
      level: '思考等级'
    },
    legend: {
      official: '官方',
      site: '本站',
      frontierOfficial: '官方前沿',
      frontierSite: '本站前沿'
    },
    spotlight: {
      best: '前沿 · 最强',
      bestNote: '智力分 {index}，比第二名高 {diff} 分',
      bestNoteTie: '智力分 {index}，与第二名并列',
      daily: '日常主力',
      dailyNote: '智力分 {index}，成本只有前沿的 1/{ratio}',
      value: '每美元最划算',
      valueNote: '每 1 美元买 {score} 分'
    },
    list: {
      title: 'TOP 15',
      subtitle: '智力分 / {metric}',
      empty: '暂无可排序的数据'
    },
    state: {
      loading: '正在加载模型价格…',
      error: '模型价格加载失败，请稍后重试',
      retry: '重试',
      empty: '没有可绘制的数据（缺少智力指数或价格）'
    },
    note: {
      source: '价格取平台模型广场的实收价（已含分组/专属倍率），官方价与思考等级取 Artificial Analysis 快照；本站的单任务成本按同比例缩放换算。',
      missingPrice: '{count} 个模型按次计费（生图/视频），没有可比的价格轴，未画入曲线',
      missingIndex: '{count} 个在售模型还没有智力指数，未画入曲线',
      missingList: '查看名单'
    }
  }
}

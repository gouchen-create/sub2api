export default {
  intelligenceCheck: {
    title: '智力检测',
    description: '让账号跑一次「鹈鹕骑自行车」绘图题，看看模型的真实智力水平。',
    subtitle: '已开启智力检测的账号各跑一次「鹈鹕骑自行车」绘图题，产出可直接预览的动态 HTML 作品。跑测只负责产出作品，通过与否由管理员人工评审；卡片数量等于已开启的账号数量，每张卡显示该账号最近一次的结果。',
    refresh: '刷新',
    runAll: '全部重跑',
    running: '跑测中…',
    rerun: '重跑',
    empty: '还没有账号。请先到「账号管理」添加账号。',
    noEnabledAccounts: '还没有账号启用智力检测。请到「账号管理」→ 编辑账号 → 智力检测，为账号打开开关。',
    previewNotice: '作品由 AI 生成，脚本在隔离沙箱中运行，可安全预览。',
    // 「源码」是把模型输出当纯文本来读：复制与下载拿到的就是库里那一串字节，不做任何改写。
    source: {
      tabPreview: '预览',
      tabSource: '源码',
      notice: '以下是模型原样输出的 HTML 源码，以纯文本展示，不会被执行。可复制或下载为 .html 文件。',
      copy: '复制',
      copied: '源码已复制到剪贴板',
      copyFailed: '复制失败，请手动选中源码再复制',
      download: '下载 .html',
      downloadFailed: '下载失败，请重试'
    },
    accountLabel: '账号 {index}',
    // 管理端 7 天竖线时间轴（左列日期 / 中间竖线圆点 / 右侧当天结果）。
    timeline: {
      today: '今天',
      emptyDay: '这天没有跑测记录',
      // 当天合计（2026-12-22）：卡片一排摆开时数不清跑了几条，把「接口给了多少、
      // 其中几条执行失败」摊在卡片上方，少一条都能立刻发现。
      // 「失败」只算跑测执行失败；评审不通过属于业务结论，不计入这里。
      daySummary: '本日 {total} 条 · 成功 {ok} · 失败 {failed}',
      // 一星期的 7 个显示名分开写：不拼接、也不依赖浏览器语言，
      // 这样中文界面永远是「周三」，英文界面永远是「Wed」。
      weekdaySun: '周日',
      weekdayMon: '周一',
      weekdayTue: '周二',
      weekdayWed: '周三',
      weekdayThu: '周四',
      weekdayFri: '周五',
      weekdaySat: '周六'
    },
    badge: {
      pass: '智力通过',
      fail: '未通过',
      unknown: '待评审',
      runFailed: '执行失败',
      running: '跑测中',
      untested: '未跑测'
    },
    card: {
      noModel: '未记录模型',
      accountMeta: '#{id} · {model}',
      accountMetaWithEffort: '#{id} · {model} · {effort}',
      publicMetaWithEffort: '{model} · 智力等级 {effort}',
      detail: '{latency} · {time}',
      noArtifact: '暂无作品',
      pendingThumbnail: '作品加载中…',
      generating: '作品生成中…',
      untestedHint: '还没有跑测记录',
      approve: '通过',
      reject: '不通过',
      reviewHint: '待评审：请人工查看作品后判定',
      reviewed: '评审于 {time}',
      reviewedNoTime: '已完成评审',
      // 记录里的账号不在当前账号列表（已删或不在第一页）时，如实说清楚，不编名字。
      accountMissing: '账号 #{id}',
      sourceBytes: '代码 {bytes} 字节',
      // 失败原因（2026-12-12 主人：「出问题之后把报错发给管理员即可」）：
      // 以前卡片只有一个「执行失败」徽章，上游到底报了什么只有去库里翻。
      errorPrefix: '失败原因：',
      errorMore: '（截断，悬停看全文）',
      // 换渠道重做出来的稿子，作品右上角那一枚低调标记（2026-12-22 主人：
      // 「大意是让懂行的用户知道该作品已换渠道生成，但是不能太直白」）。
      redoBadge: '复检版'
    },
    // 「重做（换渠道复检）」弹框（2026-12-22）。
    // 框里那段文本的下一站是 A6 的拉黑理由输入框 —— 平台只生成、只落库，
    // **不会替管理员提交拉黑**，所以这里的文案必须让人看得出来「要去 A6 提交」。
    redo: {
      button: '重做',
      hint: '换一条渠道把同一道题重新生成，并写下一份拉黑理由（3~5 条）',
      unavailable: '这条记录现在不能重做（跑测中，或不是今天的记录）',
      title: '重做：换渠道重新生成',
      from: '原渠道',
      to: '换到',
      model: '· 模型 {model}',
      modelChanged: '· 模型 {from} → {to}',
      // 原因由管理员自己挑（2026-12-22 18:3x）。
      pickReason: '拉黑原因（自己选，可多选；选完可在下面改）',
      reasonHint:
        '下面这段就是去 A6 提交拉黑时要填的理由，已按目前情况自动总结成 3~5 条，可以直接改。提交后本平台不会自动拉黑，只把这段留档并换渠道重新生成。',
      // A6 的拉黑表单最少收 5 个字（2026-12-22 主人交代），短了提交不进去。
      reasonTooShort: '封禁理由至少要 {min} 个字：A6 的拉黑表单最少收 5 个字，短了提交不进去。',
      copy: '复制理由',
      copied: '理由已复制',
      copyFailed: '复制失败：请手动选中输入框里的文本复制',
      cancel: '取消',
      submit: '确认重做并换渠道生成',
      submitting: '提交中…',
      planFailed: '取不到重做计划',
      submitFailed: '提交重做失败',
      submitted: '已换到渠道「{channel}」重新生成，等它出稿',
      // 禁用后自动换渠道补跑（2026-12-23）。
      autoRedone: '已自动换到渠道 #{account} 重新生成（复检版），等它出稿。',
      autoRedoFailed: '没能自动换渠道补跑：{error}',
      // 大图（预览弹窗）里那一行说明：卡片上只有三个字，这里补一句为什么会有这一份。
      previewHint: '：这一份不是首轮出稿，是复核后重新生成的，附当时写下的理由：'
    },
    // 后端 error_code → 人话。代码在 backend/internal/service/intelligence_check_types.go:33-42，
    // 认不出来的码原样显示，绝不吞掉（吞掉等于把唯一的排查线索弄丢）。
    errorCode: {
      PELICAN_TIMEOUT: '上游超时',
      PELICAN_STREAM_INCOMPLETE: '上游流式中断 / 返回错误',
      PELICAN_RESPONSE_TOO_LARGE: '作品超出大小上限',
      PELICAN_UNSUPPORTED_ACCOUNT: '该账号不支持这条跑测',
      PELICAN_NO_MODEL: '没有配置跑测模型',
      PELICAN_NO_HTML: '没拿到作品（无 HTML 或作品不完整）',
      PELICAN_INTERRUPTED: '跑测被中断'
    },
    reviewSubmitted: '已提交评审：{verdict}',
    reviewSubmittedSynced: '已提交评审：{verdict}（已联动账号状态）',
    // 2026-12-22：不通过 = 禁用这条上游渠道 + 自动生成封禁理由，提示里把理由原样带出来。
    reviewBanned: '已提交评审：{verdict}，已禁用渠道 #{account}。封禁理由：{reason}',
    error: {
      load: '加载智力检测数据失败',
      trigger: '提交跑测任务失败',
      review: '提交评审失败'
    }
  }
}

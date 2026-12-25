/**
 * 帕累托曲线页面的数据契约。
 *
 * 一个「点」= 某模型在某个思考等级下的一次测量：横轴是价格，纵轴是智力分。
 * 和本地 ai-pareto 一致，官方价与本站价各是一套点（同分不同价），用 isSite 区分。
 * 横轴支持两种口径：单任务成本（跑一次智力测试要多少钱）与 token 价格（1M 输入+输出）。
 */

export type ParetoMetric = 'task' | 'token'

/** 智力指数快照里的一个思考等级。 */
export interface ParetoLevel {
  level: string
  index: number
  /** 官方跑一次 AA 智力测试的成本（USD） */
  costPerTask: number
  /** 官方每百万 token 价（USD），AA 按等级分别记录 */
  priceIn: number
  priceOut: number
}

/** 智力指数快照里的一个模型（取自 Artificial Analysis）。 */
export interface ParetoIndexFamily {
  /** 平台在售模型 id，用来和 /model-plaza 返回的 model.name 对齐 */
  id: string
  name: string
  creator: string
  levels: ParetoLevel[]
}

/** frontend/src/constants/paretoIndex.json 的形状。 */
export interface ParetoIndexSnapshot {
  source: string
  indexVersion: number | null
  fetchedAt: string
  note?: string
  families: ParetoIndexFamily[]
}

/** 摊平后的一个点。 */
export interface ParetoPoint {
  id: string
  /** 平台模型 id（= model.name） */
  modelId: string
  modelName: string
  creator: string
  /** AA 的思考等级 */
  level: string
  /** 是不是该模型的最高等级 */
  isTopLevel: boolean
  index: number
  /** 每 1M tokens（输入 + 输出）的价格，USD */
  priceToken: number
  /** 跑一次智力测试的成本，USD */
  priceTask: number
  /** true = 本站价那一套点 */
  isSite: boolean
  /** 本站价来自哪个分组（取最便宜的那个） */
  groupName?: string
}

/** 构造成果：可画的点，以及没法上图的模型（缺指数 / 缺价格）。 */
export interface ParetoBuildResult {
  points: ParetoPoint[]
  /** 有价格但没有智力指数的模型 id */
  missingIndex: string[]
  /** 有指数但没有可用 token 价格的模型 id（例如纯按次计费的生图模型） */
  missingPrice: string[]
  /** 指数快照的抓取时间，页面上标数据新鲜度 */
  indexFetchedAt: string
  /** 有等级数据的模型数 */
  modelCount: number
}

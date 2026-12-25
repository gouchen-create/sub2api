import type { ModelPlazaResponse, PlazaModel } from '@/api/modelPlaza'
import type { ParetoBuildResult, ParetoIndexSnapshot, ParetoPoint } from './types'

/** 价格目录按「每 token 多少美元」存，图上统一成每 1M tokens。 */
const PER_MILLION = 1_000_000

/** 平台里没有能力指数的模型归到这一档颜色。 */
export const UNKNOWN_CREATOR = '其他'

interface PriceLike {
  input_price: number | null
  output_price: number | null
  per_request_price?: number | null
  reasoning_effort_multipliers?: Record<string, number> | null
}

/**
 * 取「1M 输入 + 1M 输出」的合计价。
 *
 * 只认 token 计价的模型：按次计费（生图/视频）的模型没有可比的价格轴，
 * 直接返回 null，让它们落在「没价格」清单里，而不是被当成 0 元画到最左边。
 */
export function tokenPricePerMillion(pricing: PriceLike | null | undefined): number | null {
  if (!pricing) return null
  const perRequest = pricing.per_request_price
  if (typeof perRequest === 'number' && perRequest > 0) return null
  const input = pricing.input_price
  const output = pricing.output_price
  if (typeof input !== 'number' || typeof output !== 'number') return null
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null
  const total = input + output
  return total > 0 ? total * PER_MILLION : null
}

/**
 * 本行生效倍率：与记账链路同源（模型级 > 用户专属 > 分组统一）。
 *
 * pricing 给的是**渠道单价**，实付 = 渠道单价 × 倍率，
 * 这是模型广场定价表 paidPerMillion() 的口径，帕累托曲线必须一致。
 */
function effectiveRate(group: ModelPlazaResponse['groups'][number], model: PlazaModel): number {
  const candidates = [model.rate_multiplier, group.user_rate_multiplier, group.rate_multiplier]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  return 1
}

/** 一个模型可能挂多个分组，取最便宜的那个作为「本站价」代表。 */
interface CheapestSite {
  /** 每 1M tokens 的实付价 */
  paidPerMillion: number
  groupName: string
  /** 该分组下各思考等级的倍率（平台配置），用来按等级缩放价格 */
  effortMultipliers: Record<string, number> | null
}

/**
 * 把 /model-plaza 的响应 + 智力指数快照拼成图表要的点。
 *
 * 关键换算：
 * - 官方价：直接用 AA 记录的各等级价（priceIn + priceOut per 1M）与官方单任务成本；
 * - 本站价：整体按「本站实付 / 官方目录价」这个比例缩放 AA 的价格与成本，
 *   再乘平台为该思考等级配置的倍率（pricing.reasoning_effort_multipliers）；
 *   这样两条曲线同分不同价，站位与 ai-pareto 原版一致。
 */
export function buildParetoPoints(
  response: ModelPlazaResponse | null | undefined,
  snapshot: ParetoIndexSnapshot
): ParetoBuildResult {
  const indexById = new Map(snapshot.families.map((family) => [family.id, family]))

  const cheapest = new Map<string, CheapestSite>()
  const officialPerMillion = new Map<string, number>()
  const seenModels = new Set<string>()

  for (const group of response?.groups ?? []) {
    for (const model of group.models ?? []) {
      seenModels.add(model.name)

      const siteBase = tokenPricePerMillion(model.pricing as PriceLike | null)
      if (siteBase !== null) {
        const paid = siteBase * effectiveRate(group, model)
        const current = cheapest.get(model.name)
        if (!current || paid < current.paidPerMillion) {
          cheapest.set(model.name, {
            paidPerMillion: paid,
            groupName: group.name,
            effortMultipliers: (model.pricing as PriceLike | null)?.reasoning_effort_multipliers ?? null
          })
        }
      }

      const official = tokenPricePerMillion(model.official_pricing as PriceLike | null)
      if (official !== null && !officialPerMillion.has(model.name)) {
        officialPerMillion.set(model.name, official)
      }
    }
  }

  const points: ParetoPoint[] = []
  const missingIndex: string[] = []
  const missingPrice: string[] = []
  let modelCount = 0

  for (const modelId of [...seenModels].sort()) {
    const family = indexById.get(modelId)
    const site = cheapest.get(modelId)
    const official = officialPerMillion.get(modelId)

    // 先判价格：按次计费（生图/视频）的模型本来就没有可比的价格轴，
    // 把它们算进「缺指数」会误导用户以为补个指数就能画上去。
    if (site === undefined || official === undefined) {
      missingPrice.push(modelId)
      continue
    }

    if (!family || family.levels.length === 0) {
      missingIndex.push(modelId)
      continue
    }

    modelCount += 1
    // 本站相对官方目录价的整体折扣；AA 的等级价按这个比例缩放成我们的实付价。
    const ratio = site.paidPerMillion / official
    const topIndex = family.levels.reduce((max, level) => (level.index > max ? level.index : max), 0)

    for (const level of family.levels) {
      const officialToken = level.priceIn + level.priceOut
      if (!Number.isFinite(officialToken) || officialToken <= 0) continue

      const effort = site.effortMultipliers?.[level.level]
      const effortMultiplier = typeof effort === 'number' && Number.isFinite(effort) && effort > 0 ? effort : 1
      const scale = ratio * effortMultiplier
      const base = {
        modelId,
        modelName: family.name,
        creator: family.creator || UNKNOWN_CREATOR,
        level: level.level,
        isTopLevel: level.index === topIndex,
        index: level.index
      }

      points.push({
        ...base,
        id: modelId + '::' + level.level,
        priceToken: officialToken,
        priceTask: level.costPerTask,
        isSite: false
      })

      points.push({
        ...base,
        id: modelId + '::site::' + level.level,
        priceToken: officialToken * scale,
        priceTask: level.costPerTask * scale,
        isSite: true,
        groupName: site.groupName
      })
    }
  }

  return { points, missingIndex, missingPrice, indexFetchedAt: snapshot.fetchedAt, modelCount }
}

/** 图的粒子只画「本站价」或「官方价」，两者切换用。 */
export function filterBySite(points: ParetoPoint[], mode: 'all' | 'official' | 'site'): ParetoPoint[] {
  if (mode === 'all') return points
  return points.filter((point) => point.isSite === (mode === 'site'))
}

/** 图表当前悬停的模型：同族的两套点一起高亮。 */
export function pointsOfModel(points: ParetoPoint[], modelId: string): ParetoPoint[] {
  return points.filter((point) => point.modelId === modelId)
}

/** 从响应里取去重后的厂商列表（图例用），顺序按出现先后。 */
export function creatorsOf(points: ParetoPoint[]): string[] {
  const out: string[] = []
  for (const point of points) {
    if (!out.includes(point.creator)) out.push(point.creator)
  }
  return out
}

/** 取响应用不到的字段时保持类型收敛，避免 any 扩散。 */
export type PlazaModelRef = PlazaModel

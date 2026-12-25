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
}

/**
 * 取「1M 输入 + 1M 输出」的合计价。
 *
 * 只认 token 计价的模型：按次计费（生图/视频）的模型没有可比的价格轴，
 * 直接返回 null，让它们落在「没价格」清单里，而不是被当成 0 元画到最左边。
 */
export function tokenPricePerMillion(pricing: PriceLike | null | undefined): number | null {
  if (!pricing) return null
  // 按次/按张计费的模型（生图、视频）即便带着 token 价，也不能和 chat 模型放在同一根价格轴上比。
  const perRequest = pricing.per_request_price
  if (typeof perRequest === 'number' && perRequest > 0) return null
  const input = pricing.input_price
  const output = pricing.output_price
  if (typeof input !== 'number' || typeof output !== 'number') return null
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null
  const total = input + output
  return total > 0 ? total * PER_MILLION : null
}

/** 一个模型可能挂多个分组，取最便宜的那个作为「本站价」代表。 */
interface CheapestSite {
  price: number
  groupName: string
}

/**
 * 本行生效倍率：与记账链路同源（模型级 > 用户专属 > 分组统一）。
 *
 * 注意 pricing 里给的是**渠道单价**，不是实付价；实付 = 渠道单价 × 倍率，
 * 这是模型广场定价表 paidPerMillion() 的口径，帕累托曲线必须一致，
 * 否则会把「5 折的分组」画成原价，整条本站曲线右移。
 */
function effectiveRate(group: ModelPlazaResponse['groups'][number], model: PlazaModel): number {
  const candidates = [model.rate_multiplier, group.user_rate_multiplier, group.rate_multiplier]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  return 1
}

/**
 * 把 /model-plaza 的响应 + 智力指数快照拼成图表要的点。
 *
 * - 官方价那套点来自 official_pricing（LiteLLM 目录价）
 * - 本站价那套点来自 pricing（实收口径，已含分组/专属倍率），多个分组取最便宜
 * - 没有能力指数的模型不进图，单独收集起来给页面提示「待补指数」
 */
export function buildParetoPoints(
  response: ModelPlazaResponse | null | undefined,
  snapshot: ParetoIndexSnapshot
): ParetoBuildResult {
  const indexById = new Map(snapshot.families.map((family) => [family.id, family]))

  const sitePrice = new Map<string, CheapestSite>()
  const officialPrice = new Map<string, number>()
  const seenModels = new Set<string>()

  for (const group of response?.groups ?? []) {
    for (const model of group.models ?? []) {
      seenModels.add(model.name)

      const base = tokenPricePerMillion(model.pricing as PriceLike | null)
      if (base !== null) {
        const site = base * effectiveRate(group, model)
        const current = sitePrice.get(model.name)
        if (!current || site < current.price) {
          sitePrice.set(model.name, { price: site, groupName: group.name })
        }
      }

      const official = tokenPricePerMillion(model.official_pricing as PriceLike | null)
      if (official !== null && !officialPrice.has(model.name)) {
        officialPrice.set(model.name, official)
      }
    }
  }

  const points: ParetoPoint[] = []
  const missingIndex: string[] = []
  const missingPrice: string[] = []

  for (const modelId of [...seenModels].sort()) {
    const family = indexById.get(modelId)
    const site = sitePrice.get(modelId)
    const official = officialPrice.get(modelId)

    // 先判价格：按次计费（生图/视频）的模型本来就没有可比的价格轴，
    // 把它们算进「缺指数」会误导用户以为补个指数就能画上去。
    if (site === undefined && official === undefined) {
      missingPrice.push(modelId)
      continue
    }

    if (!family || family.levels.length === 0) {
      missingIndex.push(modelId)
      continue
    }

    // 平台只卖一个价，没有 AA 的「思考等级 → 不同价格」，所以取该模型的最高分那一档。
    const top = family.levels.reduce((best, level) => (level.index > best.index ? level : best))

    const base = {
      modelId,
      modelName: family.name,
      creator: family.creator || UNKNOWN_CREATOR,
      level: top.level,
      isTopLevel: true,
      index: top.index,
    }

    if (official !== undefined) {
      points.push({
        ...base,
        id: modelId + '::official',
        price: official,
        isSite: false,
      })
    }

    if (site !== undefined) {
      points.push({
        ...base,
        id: modelId + '::site',
        price: site.price,
        groupName: site.groupName,
        isSite: true,
      })
    }
  }

  return {
    points,
    missingIndex,
    missingPrice,
    indexFetchedAt: snapshot.fetchedAt,
  }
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

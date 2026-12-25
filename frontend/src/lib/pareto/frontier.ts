import type { ParetoMetric, ParetoPoint } from './types'

/** 横轴取值：单任务成本，或每 1M tokens（输入 + 输出）的 token 价。 */
export function xOf(point: ParetoPoint, metric: ParetoMetric): number {
  return metric === 'task' ? point.priceTask : point.priceToken
}

/**
 * 有效前沿：按横轴升序扫描，只保留「比之前任何点都更强」的那些。
 * 同价只留最强的一个，否则阶梯线会在同一个 x 上竖跳两次。
 */
export function computeFrontier(points: ParetoPoint[], metric: ParetoMetric): ParetoPoint[] {
  const usable = points.filter((point) => {
    const x = xOf(point, metric)
    return Number.isFinite(x) && x > 0
  })
  const sorted = [...usable].sort((a, b) => xOf(a, metric) - xOf(b, metric))

  const bestAtPrice = new Map<number, ParetoPoint>()
  for (const point of sorted) {
    const x = xOf(point, metric)
    const current = bestAtPrice.get(x)
    if (!current || point.index > current.index) bestAtPrice.set(x, point)
  }

  const out: ParetoPoint[] = []
  let best = Number.NEGATIVE_INFINITY
  for (const point of [...bestAtPrice.values()].sort((a, b) => xOf(a, metric) - xOf(b, metric))) {
    if (point.index > best) {
      best = point.index
      out.push(point)
    }
  }
  return out
}

/** 阶梯前沿在某个价格上「能买到多少智力」——给标签优先级用。 */
export function frontierIndexAt(frontier: ParetoPoint[], price: number, metric: ParetoMetric): number {
  let best = Number.NEGATIVE_INFINITY
  for (const point of frontier) {
    if (xOf(point, metric) <= price) best = Math.max(best, point.index)
  }
  return best
}

/** 阶梯线：先横着走到下一个价格，再竖着上台阶。 */
export function steppedPath(frontier: ParetoPoint[], metric: ParetoMetric): Array<{ x: number; y: number }> {
  const path: Array<{ x: number; y: number }> = []
  frontier.forEach((point, index) => {
    if (index > 0) path.push({ x: xOf(point, metric), y: frontier[index - 1]!.index })
    path.push({ x: xOf(point, metric), y: point.index })
  })
  return path
}

/**
 * 价格格式化。本站价能低到 1e-4 量级，必须给有效位，
 * 否则对数刻度会整排变成「$0」。
 */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-'
  if (value >= 100) return '$' + Math.round(value)
  if (value >= 10) return '$' + Number(value.toFixed(1))
  if (value >= 1) return '$' + Number(value.toFixed(2))
  if (value >= 0.1) return '$' + Number(value.toFixed(2))
  if (value >= 0.01) return '$' + Number(value.toFixed(3))
  if (value >= 0.001) return '$' + Number(value.toFixed(4))
  return '$' + Number(value.toPrecision(2))
}

/** 每 1 美元买多少分：性价比排序用（两种口径都适用）。 */
export function pointsPerDollar(point: ParetoPoint, metric: ParetoMetric): number {
  const x = xOf(point, metric)
  return x > 0 ? point.index / x : 0
}

import { describe, expect, it } from 'vitest'
import { computeFrontier, formatUsd, pointsPerDollar, steppedPath, xOf } from '../frontier'
import type { ParetoPoint } from '../types'

function point(id: string, taskPrice: number, index: number, options: { tokenPrice?: number; isSite?: boolean } = {}): ParetoPoint {
  return {
    id,
    modelId: id,
    modelName: id,
    creator: 'OpenAI',
    level: 'top',
    isTopLevel: true,
    index,
    priceToken: options.tokenPrice ?? taskPrice * 1000,
    priceTask: taskPrice,
    isSite: options.isSite ?? false
  }
}

describe('xOf', () => {
  it('按口径取单任务成本或 token 价', () => {
    const p = point('a', 2, 50, { tokenPrice: 12 })
    expect(xOf(p, 'task')).toBe(2)
    expect(xOf(p, 'token')).toBe(12)
  })
})

describe('computeFrontier', () => {
  it('只保留越来越强的点', () => {
    const frontier = computeFrontier(
      [point('cheap-weak', 1, 40), point('cheap-strong', 1.5, 55), point('mid-weak', 2, 50), point('expensive-strong', 4, 70)],
      'task'
    )
    expect(frontier.map((p) => p.id)).toEqual(['cheap-weak', 'cheap-strong', 'expensive-strong'])
  })

  it('同价只留最强的那个', () => {
    const frontier = computeFrontier([point('a', 2, 50), point('b', 2, 60)], 'task')
    expect(frontier).toHaveLength(1)
    expect(frontier[0]!.id).toBe('b')
  })

  it('丢掉价格非法或为零的点', () => {
    const frontier = computeFrontier([point('zero', 0, 90), point('nan', Number.NaN, 95), point('ok', 3, 50)], 'task')
    expect(frontier.map((p) => p.id)).toEqual(['ok'])
  })

  it('token 口径下的前沿与单任务口径互不影响', () => {
    const a = point('a', 5, 40, { tokenPrice: 1 })
    const b = point('b', 1, 55, { tokenPrice: 9 })
    expect(computeFrontier([a, b], 'token').map((p) => p.id)).toEqual(['a', 'b'])
    expect(computeFrontier([a, b], 'task').map((p) => p.id)).toEqual(['b'])
  })

  it('空输入返回空前沿', () => {
    expect(computeFrontier([], 'task')).toEqual([])
  })
})

describe('steppedPath', () => {
  it('先横走再上台阶', () => {
    const path = steppedPath([point('a', 1, 40), point('b', 2, 55)], 'task')
    expect(path).toEqual([
      { x: 1, y: 40 },
      { x: 2, y: 40 },
      { x: 2, y: 55 }
    ])
  })
})

describe('formatUsd', () => {
  it('按数量级给有效位，极小价格不会变成 $0', () => {
    expect(formatUsd(123.4)).toBe('$123')
    expect(formatUsd(4.567)).toBe('$4.57')
    expect(formatUsd(0.42)).toBe('$0.42')
    expect(formatUsd(0.0432)).toBe('$0.043')
    expect(formatUsd(0.00432)).toBe('$0.0043')
    expect(formatUsd(0.0000432)).toBe('$0.000043')
    expect(formatUsd(null)).toBe('-')
  })
})

describe('pointsPerDollar', () => {
  it('价格为 0 时不除零', () => {
    expect(pointsPerDollar(point('zero', 0, 50), 'task')).toBe(0)
    expect(pointsPerDollar(point('x', 2, 50), 'task')).toBe(25)
  })
})

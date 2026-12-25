import { describe, expect, it } from 'vitest'
import { buildParetoPoints, tokenPricePerMillion } from '../plaza'
import type { ModelPlazaResponse } from '@/api/modelPlaza'
import type { ParetoIndexSnapshot } from '../types'

const snapshot: ParetoIndexSnapshot = {
  source: 'artificial-analysis',
  indexVersion: 5,
  fetchedAt: '2026-12-14T12:18:04.988Z',
  families: [
    {
      id: 'gpt-6-sol',
      name: 'GPT-6 Sol',
      creator: 'OpenAI',
      levels: [
        { level: 'low', index: 50, costPerTask: 1, priceIn: 4, priceOut: 8 },
        { level: 'max', index: 68, costPerTask: 3, priceIn: 10, priceOut: 20 }
      ]
    },
    {
      id: 'claude-opus-5-5',
      name: 'Claude Opus 5.5',
      creator: 'Anthropic',
      levels: [{ level: 'max', index: 63, costPerTask: 2, priceIn: 10, priceOut: 20 }]
    }
  ]
}

function model(name: string, input: number | null, output: number | null, officialIn: number | null, officialOut: number | null, effort: Record<string, number> | null = null) {
  return {
    name,
    platform: 'openai',
    pricing: { input_price: input, output_price: output, reasoning_effort_multipliers: effort },
    official_pricing: { input_price: officialIn, output_price: officialOut },
    rate_multiplier: 0.5
  }
}

function group(overrides: Record<string, unknown>, models: unknown[]): ModelPlazaResponse['groups'][number] {
  return {
    id: 1,
    name: '全部分组',
    description: '',
    platform: 'openai',
    subscription_type: 'standard',
    rate_multiplier: 0.5,
    peak_rate_enabled: false,
    peak_start: '',
    peak_end: '',
    peak_rate_multiplier: 1,
    is_exclusive: false,
    image_rate_independent: false,
    image_rate_multiplier: 1,
    video_rate_independent: false,
    video_rate_multiplier: 1,
    long_context_pricing_enabled: false,
    ...overrides,
    models
  } as unknown as ModelPlazaResponse['groups'][number]
}

describe('tokenPricePerMillion', () => {
  it('按 1M 输入 + 1M 输出合计', () => {
    expect(tokenPricePerMillion({ input_price: 3e-6, output_price: 9e-6 })).toBeCloseTo(12, 6)
  })

  it('缺一边或按次计费时返回 null', () => {
    expect(tokenPricePerMillion({ input_price: 3e-6, output_price: null })).toBeNull()
    expect(tokenPricePerMillion(null)).toBeNull()
    expect(tokenPricePerMillion({ input_price: 0, output_price: 0 })).toBeNull()
  })

  it('按次计费的生图模型即使带 token 价也不算可比价格', () => {
    // 线上真实形状：gpt-image-2 的 pricing.input_price=5e-6、output_price=0、per_request_price=0.149
    expect(tokenPricePerMillion({ input_price: 5e-6, output_price: 0, per_request_price: 0.1490313 })).toBeNull()
  })
})

describe('buildParetoPoints', () => {
  // 渠道单价 (4e-6 + 8e-6) × 1e6 = 12；官方目录 10 + 20 = 30；倍率 0.5 → 实付 6，比例 0.2
  const base = {
    description: '',
    groups: [
      group({}, [
        model('gpt-6-sol', 4e-6, 8e-6, 10e-6, 20e-6),
        model('claude-opus-5-5', 4e-6, 8e-6, 10e-6, 20e-6)
      ])
    ]
  } as unknown as ModelPlazaResponse

  it('每个等级各出官方/本站两个点，官方价取 AA 等级价', () => {
    const out = buildParetoPoints(base, snapshot)
    const official = out.points.find((p) => p.id === 'gpt-6-sol::max')
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site::max')
    expect(official).toBeTruthy()
    expect(site).toBeTruthy()
    // AA 等级价：10 + 20 = 30 美元/1M
    expect(official!.priceToken).toBeCloseTo(30, 6)
    expect(official!.priceTask).toBeCloseTo(3, 6)
    // 本站按 0.2 缩放
    expect(site!.priceToken).toBeCloseTo(6, 6)
    expect(site!.priceTask).toBeCloseTo(0.6, 6)
    expect(out.modelCount).toBe(2)
  })

  it('思考等级倍率会乘到本站价上', () => {
    const withEffort = {
      description: '',
      groups: [group({}, [model('gpt-6-sol', 4e-6, 8e-6, 10e-6, 20e-6, { low: 2 })])]
    } as unknown as ModelPlazaResponse
    const out = buildParetoPoints(withEffort, snapshot)
    const lowSite = out.points.find((p) => p.id === 'gpt-6-sol::site::low')
    const maxSite = out.points.find((p) => p.id === 'gpt-6-sol::site::max')
    // low 的 AA 价 = 4 + 8 = 12，比例 0.2，倍率 2 → 4.8
    expect(lowSite!.priceToken).toBeCloseTo(4.8, 6)
    expect(maxSite!.priceToken).toBeCloseTo(6, 6)
  })

  it('同一模型挂多个分组时取最便宜的那个', () => {
    const twoGroups = {
      description: '',
      groups: [
        group({ id: 1, name: '全部分组' }, [model('gpt-6-sol', 4e-6, 8e-6, 10e-6, 20e-6)]),
        group({ id: 2, name: '月卡' }, [model('gpt-6-sol', 2e-6, 4e-6, 10e-6, 20e-6)])
      ]
    } as unknown as ModelPlazaResponse
    const out = buildParetoPoints(twoGroups, snapshot)
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site::max')
    expect(site!.groupName).toBe('月卡')
  })

  it('模型没有 rate_multiplier 时回落到分组倍率', () => {
    const withoutModelRate = {
      description: '',
      groups: [
        group({ rate_multiplier: 0.25 }, [
          {
            name: 'gpt-6-sol',
            platform: 'openai',
            pricing: { input_price: 4e-6, output_price: 8e-6 },
            official_pricing: { input_price: 10e-6, output_price: 20e-6 }
          }
        ])
      ]
    } as unknown as ModelPlazaResponse
    const out = buildParetoPoints(withoutModelRate, snapshot)
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site::max')
    // 12 × 0.25 = 3；官方 30；比例 0.1 → 本站 3
    expect(site!.priceToken).toBeCloseTo(3, 6)
  })

  it('没有指数的模型进 missingIndex，不上图', () => {
    const unknown = {
      description: '',
      groups: [group({}, [model('gpt-9-unknown', 1e-6, 1e-6, 1e-6, 1e-6)])]
    } as unknown as ModelPlazaResponse
    const out = buildParetoPoints(unknown, snapshot)
    expect(out.points).toEqual([])
    expect(out.missingIndex).toEqual(['gpt-9-unknown'])
  })

  it('按次计费又没有指数的模型算 missingPrice，不算缺指数', () => {
    const imageOnly = {
      description: '',
      groups: [
        group({}, [
          {
            name: 'gpt-image-9',
            platform: 'openai',
            pricing: { input_price: 5e-6, output_price: 0, per_request_price: 0.149 },
            official_pricing: { input_price: 5e-6, output_price: null }
          }
        ])
      ]
    } as unknown as ModelPlazaResponse
    const out = buildParetoPoints(imageOnly, snapshot)
    expect(out.missingIndex).toEqual([])
    expect(out.missingPrice).toEqual(['gpt-image-9'])
  })

  it('响应为空时不抛错', () => {
    const out = buildParetoPoints(null, snapshot)
    expect(out.points).toEqual([])
    expect(out.modelCount).toBe(0)
  })
})

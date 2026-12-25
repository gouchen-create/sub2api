import { describe, expect, it } from 'vitest'
import { buildParetoPoints, tokenPricePerMillion } from '../plaza'
import type { ModelPlazaResponse } from '@/api/modelPlaza'
import type { ParetoIndexSnapshot } from '../types'

const snapshot: ParetoIndexSnapshot = {
  source: 'artificial-analysis',
  indexVersion: 5,
  fetchedAt: '2026-12-14T12:18:04.988Z',
  families: [
    { id: 'gpt-6-sol', name: 'GPT-6 Sol', creator: 'OpenAI', levels: [{ level: 'low', index: 50 }, { level: 'max', index: 68 }] },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', creator: 'Anthropic', levels: [{ level: 'max', index: 63 }] }
  ]
}

function model(name: string, input: number | null, output: number | null, officialIn: number | null, officialOut: number | null) {
  return {
    name,
    platform: 'openai',
    pricing: { input_price: input, output_price: output },
    official_pricing: { input_price: officialIn, output_price: officialOut },
    rate_multiplier: 0.5
  }
}

function response(groups: ModelPlazaResponse['groups']): ModelPlazaResponse {
  return { description: '', groups }
}

describe('tokenPricePerMillion', () => {
  it('按 1M 输入 + 1M 输出合计并换算到每 1M', () => {
    expect(tokenPricePerMillion({ input_price: 3e-6, output_price: 9e-6 })).toBeCloseTo(12, 6)
  })

  it('缺一边或按次计费时返回 null', () => {
    expect(tokenPricePerMillion({ input_price: 3e-6, output_price: null })).toBeNull()
    expect(tokenPricePerMillion(null)).toBeNull()
    expect(tokenPricePerMillion({ input_price: 0, output_price: 0 })).toBeNull()
  })

  it('按次计费的生图模型即使带 token 价也不算可比价格', () => {
    // 线上真实形状：gpt-image-2 的 pricing.input_price=5e-6、output_price=0、per_request_price=0.149
    expect(
      tokenPricePerMillion({ input_price: 5e-6, output_price: 0, per_request_price: 0.1490313 })
    ).toBeNull()
  })
})

describe('buildParetoPoints', () => {
  const base = response([
    {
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
      models: [model('gpt-6-sol', 4e-6, 8e-6, 10e-6, 20e-6)]
    }
  ]) as unknown as ModelPlazaResponse

  it('同时产出官方价与本站价两个点，指数取最高等级', () => {
    const out = buildParetoPoints(base, snapshot)
    const official = out.points.find((p) => p.id === 'gpt-6-sol::official')
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site')
    expect(official).toBeTruthy()
    expect(site).toBeTruthy()
    expect(official!.price).toBeCloseTo(30, 6)
    // 渠道单价 (4e-6 + 8e-6) × 1e6 = 12，再乘本行倍率 0.5 = 6
    expect(site!.price).toBeCloseTo(6, 6)
    expect(official!.index).toBe(68)
    expect(out.missingIndex).toEqual([])
  })

  it('同一模型挂多个分组时取最便宜的那个', () => {
    const withTwoGroups = response([
      ...(base.groups as ModelPlazaResponse['groups']),
      {
        ...(base.groups[0] as ModelPlazaResponse['groups'][number]),
        id: 2,
        name: '月卡',
        models: [model('gpt-6-sol', 2e-6, 4e-6, 10e-6, 20e-6)]
      }
    ]) as ModelPlazaResponse
    const out = buildParetoPoints(withTwoGroups, snapshot)
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site')
    // 月卡组：(2e-6 + 4e-6) × 1e6 = 6，再乘 0.5 = 3
    expect(site!.price).toBeCloseTo(3, 6)
    expect(site!.groupName).toBe('月卡')
  })

  it('模型没有 rate_multiplier 时回落到分组倍率', () => {
    const withoutModelRate = response([
      {
        ...(base.groups[0] as ModelPlazaResponse['groups'][number]),
        rate_multiplier: 0.25,
        models: [
          {
            name: 'gpt-6-sol',
            platform: 'openai',
            pricing: { input_price: 4e-6, output_price: 8e-6 },
            official_pricing: { input_price: 10e-6, output_price: 20e-6 }
          }
        ]
      }
    ]) as unknown as ModelPlazaResponse
    const out = buildParetoPoints(withoutModelRate, snapshot)
    const site = out.points.find((p) => p.id === 'gpt-6-sol::site')
    expect(site!.price).toBeCloseTo(3, 6)
  })

  it('没有指数的模型进 missingIndex，不上图', () => {
    const withUnknown = response([
      {
        ...(base.groups[0] as ModelPlazaResponse['groups'][number]),
        models: [model('gpt-9-unknown', 1e-6, 1e-6, 1e-6, 1e-6)]
      }
    ]) as ModelPlazaResponse
    const out = buildParetoPoints(withUnknown, snapshot)
    expect(out.points).toEqual([])
    expect(out.missingIndex).toEqual(['gpt-9-unknown'])
  })

  it('按次计费的生图模型记进 missingPrice', () => {
    const imageOnly = response([
      {
        ...(base.groups[0] as ModelPlazaResponse['groups'][number]),
        models: [
          {
            name: 'gpt-6-sol',
            platform: 'openai',
            pricing: { input_price: null, output_price: null, per_request_price: 0.04 },
            official_pricing: null,
            rate_multiplier: 0.5
          }
        ]
      }
    ]) as unknown as ModelPlazaResponse
    const out = buildParetoPoints(imageOnly, snapshot)
    expect(out.points).toEqual([])
    expect(out.missingPrice).toEqual(['gpt-6-sol'])
  })

  it('按次计费又没有指数的模型算 missingPrice，不算缺指数', () => {
    const imageOnly = response([
      {
        ...(base.groups[0] as ModelPlazaResponse['groups'][number]),
        models: [
          {
            name: 'gpt-image-9',
            platform: 'openai',
            pricing: { input_price: 5e-6, output_price: 0, per_request_price: 0.149 },
            official_pricing: { input_price: 5e-6, output_price: null },
            rate_multiplier: 0.03
          }
        ]
      }
    ]) as unknown as ModelPlazaResponse
    const out = buildParetoPoints(imageOnly, snapshot)
    expect(out.missingIndex).toEqual([])
    expect(out.missingPrice).toEqual(['gpt-image-9'])
  })

  it('响应为空时不抛错', () => {
    const out = buildParetoPoints(null, snapshot)
    expect(out.points).toEqual([])
    expect(out.missingIndex).toEqual([])
  })
})

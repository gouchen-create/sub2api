/**
 * 套图（Ozon 卡片一套 8 张）：**一张商品图 → 8 张不同画面的成品图**。
 *
 * 和「爆款复刻」的区别：
 *   - 爆款复刻：版式抄同行的参考图，一张参考图出一张
 *   - 套图：版式来自固定的 8 张脚本（主图/痛点/模特/生活/细节×3/尺寸…），**不需要同行的图**
 *
 * 脚本本身不在这里 —— 在 `lib/aiImagePrompts.ts` 的 `buildOzonScript()`（和网页版同一份）。
 * 这里只负责：把脚本拼成提示词 → 拿**我们自己的商品图**当参考图 → 逐张出图。
 */
import { buildOzonScript, type OzonScriptCard, type OzonScriptContext } from './aiImagePrompts.ts'
import { errorText, generateImages, type GatewayConfig, type ImageInput } from './gateway.ts'
import { composeImagePrompt } from './hotcopy.ts'

export interface SuiteRequest {
  /** 我们的商品图（必填）。套图的每一张都拿它当参考图，保证是本商品 */
  productImages: ImageInput[]
  /** 商品是什么，例如「仿真龟背竹盆栽」。必填 —— 8 张脚本全靠它 */
  product: string
  /** 三条卖点。建议直接写俄语（会印在图上） */
  sp1?: string
  sp2?: string
  sp3?: string
  /** 客户的痛点 / 和别人的差异（可选，写在痛点对比图上） */
  pain?: string
  diff?: string
  /** 生活场景（英文给模型、中文给界面看）。不填用默认场景 */
  sceneEn?: string
  sceneZh?: string
  /** 商品主色（视觉模型识别的，或你自己填）。填了第 1 张主图会按它配色 */
  mainColorName?: string
  mainColorHex?: string
  /** 商品真实尺寸，例如「高 120 厘米」。模特图和尺寸图靠它 */
  productSize?: string
  model?: string
  size?: string
  /** 每张出几张，默认 1 */
  perCard?: number
  /** 同时出几张，默认 3 */
  concurrency?: number
  /** 商品一致性锁定，默认开 */
  locked?: boolean
  baseDir?: string
}

export interface SuiteCardResult {
  index: number
  key: string
  title: string
  prompt: string
  images: string[]
  channel?: 'async' | 'sync'
  taskId?: string
  error?: string
}

export interface SuiteResult {
  /** 8 张的脚本（中文版 + 英文版） */
  cards: OzonScriptCard[]
  results: SuiteCardResult[]
  warnings: string[]
}

/** 把商品资料拼成 8 张脚本（不调任何模型，纯本地拼）。 */
export function buildSuiteCards(request: SuiteRequest): OzonScriptCard[] {
  const ctx: OzonScriptContext = {
    product: request.product,
    sp1: request.sp1,
    sp2: request.sp2,
    sp3: request.sp3,
    pain: request.pain,
    diff: request.diff,
    sceneEn: request.sceneEn,
    sceneZh: request.sceneZh,
    mainColorName: request.mainColorName,
    mainColorHex: request.mainColorHex,
    productSize: request.productSize,
  }
  return buildOzonScript(ctx)
}

/**
 * 跑一套套图：拼脚本 → 逐张出图（默认并发 3）。
 * 单张失败不拖垮整批；失败原因写在该张卡上。
 */
export async function runSuite(
  cfg: GatewayConfig,
  request: SuiteRequest,
  onEvent: (message: string) => void = () => {},
): Promise<SuiteResult> {
  const baseDir = request.baseDir || process.cwd()
  const warnings: string[] = []
  if (!request.productImages?.length) throw new Error('套图必须给一张自己的商品图（product_images）')
  if (!request.product?.trim()) throw new Error('套图必须给商品名（product），例如「仿真龟背竹盆栽」')

  const product = request.productImages[0]
  const cards = buildSuiteCards(request)
  onEvent(`套图脚本拼好了：${cards.length} 张（${cards.map((c) => c.title.replace(/^第 \d+ 张 · /, '')).join(' / ')}）`)

  const results: SuiteCardResult[] = cards.map((card) => ({
    index: card.index,
    key: card.key,
    title: card.title,
    // 套图送的图就是自己的商品图 → 我们的商品是第 1 张
    prompt: composeImagePrompt(card, { locked: request.locked, hasReference: true, productImageNumber: 1 }),
    images: [],
  }))

  const perCard = Math.max(1, request.perCard ?? 1)
  const concurrency = Math.max(1, Math.min(request.concurrency ?? 8, cards.length))
  let cursor = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      const position = cursor
      cursor += 1
      if (position >= cards.length) return
      const card = cards[position]
      const target = results[position]
      try {
        onEvent(`第 ${card.index} 张：出图中…（${card.title}` + ')' )
        const out = await generateImages(cfg, {
          prompt: target.prompt,
          // 套图每一张都带**我们自己的商品图**当参考图，保证出来的是同一件商品
          images: [product],
          model: request.model || cfg.imageModel,
          size: request.size,
          n: perCard,
          baseDir,
          onProgress: (message) => onEvent(`第 ${card.index} 张：${message}`),
        })
        target.images = out.images
        target.channel = out.channel
        target.taskId = out.taskId
        onEvent(`第 ${card.index} 张：完成（${out.images.length} 张）`)
      } catch (error) {
        target.error = errorText(error)
        onEvent(`第 ${card.index} 张：失败 —— ${target.error}`)
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const ok = results.filter((item) => item.images.length).length
  onEvent(`套图跑完：成功 ${ok}/${cards.length} 张`)
  return { cards, results, warnings }
}

/** 把套图结果整理成报告（和爆款复刻的报告结构保持一致，便于同一套工具读）。 */
export function buildSuiteReport(result: SuiteResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    mode: 'suite',
    ...extra,
    warnings: result.warnings,
    cards: result.results.map((item) => ({
      index: item.index,
      title: item.title,
      prompt: item.prompt,
      images: item.images,
      channel: item.channel,
      taskId: item.taskId,
      error: item.error,
    })),
  }
}

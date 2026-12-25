/**
 * 爆款复刻的完整流程（技能包自带实现，和平台网页版「电商改图 → 爆款复刻」一致）。
 *
 * 三步：
 *   ① 拆解：把「同行的参考图」+「我们的商品图」一起交给视觉模型，
 *      拿回这张参考图的**分块版式**（位置 / 类型 / 字号 / 占比）和**改写过的俄语文案**；
 *   ② 成卡：一个版式 = 一张脚本 = 一张出图（张数 = 参考图张数）；
 *   ③ 出图：每张卡带着「它对应的那张参考图 + 我们的商品图」去生图。
 *
 * 提示词模板本身**不在这里**：它们逐字复制在 lib/aiImagePrompts.ts 与 lib/aiImageHot.ts，
 * 那两个文件是 frontend/src/api/ 下的同名文件的原样副本 —— 网页版改了提示词，
 * 重新复制一遍即可，两边就不会走偏。
 */
import {
  PRODUCT_LOCK,
  productLockPrompt,
  OZON_SYSTEM_PROMPT_EN,
} from './aiImagePrompts.ts'
import {
  extractJsonObject,
  HOT_LAYOUT_PROMPT,
  HOT_LAYOUT_TEMPERATURE,
  HOT_VISION_TIMEOUT_MS,
  parseHotLayout,
  buildHotLayoutCards,
  SHOT_LABELS,
  reviewHotImageWithRetry,
  type HotLayout,
  type HotReviewVerdict,
} from './aiImageHot.ts'
import type { OzonScriptCard } from './aiImagePrompts.ts'
import { describeLessons } from './lessons.ts'
import { normalizeForSave } from './webp.ts'
import { cacheRead, cacheWrite, hashFile, hashUrl, pickProductFacts, type ProductFacts } from './imageCache.ts'
import {
  chat,
  generateImages,
  KNOWN_VISION_MODELS,
  type GatewayConfig,
  type ImageInput,
  GatewayError,
} from './gateway.ts'

/**
 * 结尾再压一次「图上一个汉字都不许有」。
 *
 * 【和网页版完全一致】网页版这段写在 `AIImageView.vue` 的 `NO_CHINESE_TAIL`。
 * 模型对**结尾**的服从度明显高于中段，所以再压一次是有用的。
 */
/**
 * 【2026-11-14 主人要求】"查看原图的时候要看图上有没有对应商品的尺寸"。
 *
 * 为什么必须单独要求：拆解提示词只让它抄版式，规格数字常常藏在**大标题/角标/卖点胶囊/图注**里，
 * 模型不会主动单独列出来。于是成品里就会带出**竞品的规格**（垫枕尺寸、耳机线长、绿植高度…），
 * 买家看到的是人家的参数 —— 这是要出事的。
 *
 * 所以这里加一条"额外要求"：除了版式，**必须把图上的规格文字抄出来**，单独放在 specs 字段里。
 */
export const SPEC_READ_INSTRUCTION = `

[额外要求 —— 必须做]
除了版式，还要**把这张图上的商品尺寸/规格文字找出来**（例如 160 см、23×18,5×3,3 см、500 мл、высота 60 см、120×60×75 см、2 м、60 кг）。
注意：这些数字可能藏在大标题、角标、图注、尺寸线、卖点胶囊、参数列表里 —— **任何一张图都要看，不要以为只有"尺寸图"才有**。
在返回的 JSON 里**额外**加两个字段：
"specs": ["原样抄下来的规格文字", ...]（一个都没有就给空数组 []）；
"specs_note": "这些数字分别出现在画面的什么位置（中文，一句话）"。`

/** 从拆解返回里读「图上出现的规格」。读不到就给空数组（不抛错）。 */
export function readReferenceSpecs(raw: string): string[] {
  const parsed = extractJsonObject(raw)
  if (!parsed) return []
  const value = (parsed as Record<string, unknown>).specs
  if (!Array.isArray(value)) return []
  return value.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 20)
}

/**
 * 给这张卡加"尺寸规矩"。
 * - **给了我们的真实尺寸** → 只许用我们的；参考图上的那些数字一律不许出现
 * - **没给** → 参考图上的那些数字**一个都不许出现**（位置照留，只把数字去掉）；也不许自己编
 */
/**
 * 并发试多个视觉模型，**谁先给出能解析的结果就用谁**。
 *
 * 【2026-11-28 新增，替代原来的串行 for 循环】
 *
 * 原来的做法是一个模型试完再试下一个：慢的那个必须等满超时才轮到下一个，
 * 6 张批量的日志里出现过连续三四轮换模型、白等几分钟的情况。
 *
 * 这里的语义：
 *   · 一次最多 `width` 个模型同时在飞；
 *   · 任何一个返回**可解析**的结果 → 立刻 resolve，其余请求的结果直接丢弃；
 *   · 某一个失败（超时 / 报错 / 解析不出来）→ **不补位**，等其余的；
 *     这样宽度 4 时最坏情况也只是「4 个都挂」，不会退化成串行。
 *
 * 为什么不补位：补位会让"某个模型稳定挂掉"时无限拉长，而实际收益很小 ——
 * 候选池就 5 个，4 个并发已经覆盖绝大多数情况。
 *
 * 全部失败时返回 `{ layout: null, raw }`，交给调用方按原来的失败路径处理
 * （记 warning、这张参考图跳过），行为与改动前一致。
 */
async function raceVisionModels(params: {
  cfg: GatewayConfig
  models: string[]
  width: number
  prompt: string
  images: ImageInput[]
  temperature: number
  timeoutMs: number
  baseDir: string
  onParse: (raw: string) => HotLayout | null
}): Promise<{ layout: HotLayout | null; raw: string; model: string }> {
  const { models, width, onParse } = params
  const racers = models.slice(0, Math.max(1, width))
  if (!racers.length) return { layout: null, raw: '', model: '' }

  return new Promise((resolve) => {
    let done = false
    let failed = 0
    let firstRaw = ''
    let firstModel = ''

    for (const model of racers) {
      void chat(params.cfg, {
        prompt: params.prompt,
        images: params.images,
        model,
        temperature: params.temperature,
        timeoutMs: params.timeoutMs,
        baseDir: params.baseDir,
      })
        .then((rawText) => {
          if (done) return
          if (!firstRaw) {
            firstRaw = rawText
            firstModel = model
          }
          const layout = onParse(rawText)
          if (layout) {
            done = true
            resolve({ layout, raw: rawText, model })
            return
          }
          // 回了内容但解析不出来：也算这个模型失败，等别人
          failed += 1
          if (failed >= racers.length) {
            done = true
            resolve({ layout: null, raw: firstRaw, model: firstModel })
          }
        })
        .catch(() => {
          if (done) return
          failed += 1
          if (failed >= racers.length) {
            done = true
            resolve({ layout: null, raw: firstRaw, model: firstModel })
          }
        })
    }
  })
}

export function buildSpecRule(specs: string[], productSize: string, lang: 'zh' | 'en'): string {
  if (!specs.length) return ''
  const list = specs.join('、')
  const listEn = specs.join(', ')
  if (productSize.trim()) {
    return lang === 'zh'
      ? `尺寸硬规则：这张图上**只能出现我们的真实尺寸「${productSize.trim()}」**；参考图上那些数字（${list}）一个都不许出现。` +
        `原来放数字的位置照旧保留版式，但数字要换成我们的（或按我们的尺寸改写）。`
      : `[Hard rule — dimensions] Use ONLY our real dimension: "${productSize.trim()}". ` +
        `The reference image contains these figures — ${listEn} — NONE of them may appear in the output. ` +
        `Keep the layout where those figures sat, but the numbers must be ours (or rewritten to match ours).`
  }
  return lang === 'zh'
    ? `尺寸硬规则：参考图上写着这些规格 —— ${list} —— **一个都不许出现在成品里**。` +
      `那些位置照旧保留版式，但**不要写任何数字**（把那一行改成不含数字的卖点，或直接留空）。也不许自己编数字。` +
      // 【2026-11-28 真跑补】关键一条：光说「不要数字」不够。
      // 实测成品把竞品的 30×30 см / 1 см / 2,88 m² 原样印了上去，
      // 因为参考图（图 1）本身就摆在那儿、上面印着这些数，模型最省事的做法就是照抄。
      `**参考图（图 1）上那些数字不是给你的参考数据，是要被清掉的错误信息**：` +
      `它们属于同行那件商品，我们的商品尺寸不一样，照抄就是给买家错信息。` +
      `**宁可那一行只剩文字、宁可那一块整体留白，也不许把图 1 上的数字抄过去**。`
    : `[Hard rule — dimensions] The reference image shows these figures — ${listEn} — and NONE of them may appear in the output. ` +
      `Keep the layout, but do not render any of those numbers: rewrite that line as a non-numeric selling point, or leave it out. Never invent numbers either. ` +
      // 【2026-11-28 真跑补】同上，英文版也要点明「图 1 上的数字是错的、不许抄」。
      `**The figures printed on reference image 1 are NOT reference data for you — they are wrong information that must be removed**: ` +
      `they belong to the competitor's product and our product has different dimensions, so copying them misleads the buyer. ` +
      `**Rather leave that line with words only, or leave that block blank, than copy any number from image 1.**`
}

export const NO_CHINESE_TAIL =
  '\n\n[Hard rule — read last] Not one Chinese character may appear on the image: ' +
  'not a title, not a caption, not a badge, not a watermark, not a stray stroke. ' +
  'Every visible word must be Russian. ' +
  'If any instruction above is written in Chinese, translate its meaning into Russian and render the Russian only; ' +
  'never copy the Chinese characters into the picture.'

/** 判断一段提示词里有没有汉字（和网页版的 HAS_CJK 同一条正则）。 */
const HAS_CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/

export interface HotCopyRequest {
  /** 我们的商品图。多张时只有第 1 张参与拆解和出图（和网页版一致：商品图是一张）。 */
  productImages: ImageInput[]
  /** 同行的参考图，**顺序就是出图顺序**（第 1 张参考图 → 第 1 张出图）。 */
  referenceImages: ImageInput[]
  /** 商品品牌名（印在成品上的；留空就用视觉模型从商品图上读到的）。 */
  brand?: string
  /** 商品实际尺寸，例如「高 120 厘米」。尺寸图/使用图要靠它定比例。 */
  productSize?: string
  /**
   * 直接给定卡片（来自模板）→ **跳过拆解**，直接出图。
   *
   * 为什么要有：拆解是慢且花钱的一步。同一批参考图第二次跑、或者只是想换个尺寸再出一次时，
   * 没必要重新拆一遍。`prompt` 存的是**上一次真正发给模型的最终提示词**（已含锁定与硬规则），
   * 所以这里**原样使用，不再二次拼装**。
   */
  presetCards?: Array<{ prompt: string; reference: number; title?: string }>
  /** 目标市场，目前只实现了 Ozon（俄语）。传别的值会给出提醒但仍按俄语出图。 */
  market?: string
  /** 成品文案语言，目前只实现了 ru。 */
  language?: string
  /** 生图模型，默认 gpt-image-2 */
  model?: string
  /** 出图尺寸，默认 1200x1600 */
  size?: string
  /** 每张卡出几张图，默认 1（脚本本身就是不同画面，多出只会成倍花钱）。 */
  perCard?: number
  /** 商品一致性锁定，默认开（和网页版默认一致）。 */
  locked?: boolean
  /** 出图并发数，默认 2（网页版默认 3，但脚本里打上游更容易被限流，这里保守一点）。 */
  concurrency?: number
  /**
   * 只拆解 + 成卡，**不出图**（CLI 的 `--dry-run`）。
   * 提示词照样拼好放进结果里，方便先看脚本对不对再花钱。
   */
  analyzeOnly?: boolean
  /**
   * 出图后复核（默认**关**）。
   * 开了每张图多 1 次视觉请求；复核不通过只把这一张重做一次（最多一次），不整批重跑。
   */
  reviewResult?: boolean
  /** 复核不通过时是否允许自动重做这一张（默认 false = 只报告） */
  reviewFix?: boolean
  /** 关掉图片内容缓存（默认用缓存；`--no-cache`）。想强制重读时用。 */
  noCache?: boolean
  /**
   * 本单**不出现任何尺寸与规格标注**（默认 false，行为不变）。
   * 开了之后：参考图上的规格行/尺寸标签/数量角标整块剔除，尺寸段也不再加。
   */
  hideSize?: boolean
  /** 图片相对路径的解析基准，默认当前工作目录。 */
  baseDir?: string
}

export interface HotCopyCardResult {
  index: number
  title: string
  /** 这张卡对应第几张参考图（1 开始） */
  reference: number
  /** 真正发给生图模型的提示词 */
  prompt: string
  images: string[]
  channel?: 'async' | 'sync'
  taskId?: string
  /** 出图复核的结论；没开复核（reviewResult）时为 null */
  review?: HotReviewVerdict | null
  /** 这一张是不是因为复核不通过而重做过 */
  retried?: boolean
  error?: string
}

export interface HotCopyResult {
  /** 拆解出来的版式（失败的参考图不会出现在这里） */
  layouts: HotLayout[]
  /** 成卡结果（含用户可读的中文版与发给模型的英文版） */
  cards: OzonScriptCard[]
  /** 每张卡的出图结果 */
  results: HotCopyCardResult[]
  /** 过程提醒：某张参考图拆解失败、某个模型没识别出来之类 */
  warnings: string[]
  /** 视觉模型从我们商品图上读到的品牌（多条里取第一条非空） */
  detectedBrand: string
  /**
   * 【看尺寸】每张参考图上读到的**规格文字**（主人 2026-11-14 要求）。
   * 用途：① 给模型下"不许照抄"的硬规则；② 报给主人核对（他自己决定要不要给真实尺寸）。
   */
  referenceSpecs: Array<{ index: number; specs: string[] }>
}

/** 拼出发给生图模型的最终提示词（和网页版 buildEffectivePrompt 一致）。 */
export function composeImagePrompt(
  card: OzonScriptCard,
  options: {
    locked?: boolean
    hasReference?: boolean
    /**
     * 我们的商品图是**第几张**（爆款复刻 = 第 2 张：第 1 张是同行参考图；套图 = 第 1 张）。
     * 【2026-11-18】不传就按第 1 张（套图）算，保持原行为。
     */
    productImageNumber?: number
  } = {},
): string {
  const body = card.promptEn || card.prompt
  const cjkNotice = HAS_CJK.test(body)
    ? '[Note] Some Chinese text below is an instruction from the operator. ' +
      'Translate its meaning into Russian and render only the Russian. Do not render the Chinese characters.\n'
    : ''
  const composed = `${cjkNotice}${body}${NO_CHINESE_TAIL}`
  if (options.locked !== false && options.hasReference !== false) {
    return `${productLockPrompt(options.productImageNumber ?? 1)}${composed}`
  }
  return composed
}

function errorText(error: unknown): string {
  if (error instanceof GatewayError) return `${error.message}（HTTP ${error.status}${error.code ? ' / ' + error.code : ''}）`
  return error instanceof Error ? error.message : String(error)
}

/**
 * 跑完一整轮爆款复刻。
 *
 * 【2026-11-14 改成"流水线"】以前是"先把 N 张参考图全拆解完，再开始出图"——两段时间首尾相接。
 * 现在改成：**一张参考图一个任务**（拆解 → 成卡 → 出图），同时跑 `concurrency` 个任务。
 * 直观效果：10 张参考图从"每组单独调一次"的 20 多分钟，压到几分钟（拆解和出图叠在一起了）。
 *
 * 代价：并发高了对上游更凶（容易 503/限流），所以它是**参数**，默认 3，可以调低甚至设 1。
 */
export async function runHotCopy(
  cfg: GatewayConfig,
  request: HotCopyRequest,
  onEvent: (message: string) => void = () => {},
): Promise<HotCopyResult> {
  const baseDir = request.baseDir || process.cwd()
  const warnings: string[] = []

  if (!request.referenceImages?.length) throw new GatewayError('至少要给一张同行参考图', 0, 'bad_request')
  if (!request.productImages?.length) throw new GatewayError('至少要给一张自己的商品图', 0, 'bad_request')

  if (request.market && request.market.toLowerCase() !== 'ozon') {
    warnings.push(`目标市场填的是 ${request.market}，但当前模板只按 Ozon（俄语）出图，已按 Ozon 继续。`)
  }
  if (request.language && request.language.toLowerCase() !== 'ru') {
    warnings.push(`文案语言填的是 ${request.language}，但当前模板只出俄语文案，已按俄语继续。`)
  }

  // ---- 开跑前先看教训库：上次踩过的坑，这次提前说 ----
  const lessonHints = describeLessons(5).filter((line) => /请求体太大|大图|掐断/.test(line))
  if (lessonHints.length) {
    onEvent(`⚠️ 上次在这个站点踩过：${lessonHints.join('；')}`)
  }

  const product = request.productImages[0]
  const refs = request.referenceImages
  const preset = request.presetCards && request.presetCards.length ? request.presetCards : null
  const count = preset ? preset.length : refs.length
  const brandInput = (request.brand || '').trim()
  const sizeInput = (request.productSize || '').trim()
  const perCard = Math.max(1, request.perCard ?? 1)

  /**
   * 同时在跑几个"参考图任务"。默认 3。
   * 1 = 老行为（一张一张来，最稳最慢）；3 = 推荐；5 以上容易把上游打急。
   */
  // 【2026-11-18 实测】并发 3 → 每张 40.3 秒；并发 8 → 每张 17.1 秒（8/8 成功、无限流）。
// 波次时间不变（约 130 秒），并发越高每波塞得越多 → 直接改默认值。
const DEFAULT_CONCURRENCY = 8
  const slider = Math.max(1, Math.min(request.concurrency ?? DEFAULT_CONCURRENCY, Math.max(1, count)))

  if (preset) onEvent(`模板复用：跳过拆解，直接出 ${preset.length} 张（并发 ${slider}）`)
  else if (count > 1) onEvent(`共 ${count} 张参考图，并发 ${slider} 跑（拆解和出图叠在一起）`)

  // 每个位置一个槽：失败的会留空，最后按顺序把成功的挑出来（保持老契约：只报成功的）
  const slotCard: Array<OzonScriptCard | null> = new Array(count).fill(null)
  const slotResult: Array<HotCopyCardResult | null> = new Array(count).fill(null)
  const layouts: HotLayout[] = []
  /** 每张参考图上读到的规格（见 HotCopyResult.referenceSpecs） */
  const referenceSpecs: Array<{ index: number; specs: string[] }> = []
  let detectedBrand = ''

  let cursor = 0
  let finished = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      const position = cursor
      cursor += 1
      if (position >= count) return

      const label = `参考图 ${position + 1}/${count}`
      let card: OzonScriptCard | null = null
      let referenceIndex = position + 1

      if (preset) {
        const item = preset[position]
        referenceIndex = item.reference || position + 1
        card = {
          index: position + 1,
          key: `preset_${String(position + 1).padStart(2, '0')}`,
          title: item.title || `第 ${position + 1} 张 · 模板复用`,
          prompt: '',
          promptEn: item.prompt,
        }
      } else {
        try {
          onEvent(`${label}：拆解中…`)
          /*
           * 【2026-11-18 实测】"换模型重试"不能只在**报错**时做：
           *   · claude-sonnet-5 这个下午一直在 502/503（上游账号池闪断）；
           *   · 退到 gemini-4-argon 时，面对这段长 JSON 提示词它有时**只回一个 "ok"** ——
           *     请求成功、格式完全不对，parseHotLayout 返回 null，于是原来直接"这张参考图跳过"，
           *     白白丢掉一张成品（产品4 第一轮就是这么丢了 4 张）。
           * 所以：回了内容但**解析不出来**，也要换下一个候选模型再试。
           */
          /*
           * 【2026-11-18 新增·图片内容缓存】同一张参考图 / 商品图再跑时不用重读（见 lib/imageCache.ts）。
           * 命中参考图缓存 = 省一次 30 秒的识别；商品事实单独缓存 = 整批共用一份描述（消批内漂移）。
           */
          const refInput = refs[position]
          const refKey = hashFile(refInput.file) || hashUrl(refInput.url)
          const prodKey = hashFile(product.file) || hashUrl(product.url)
          const useCache = request.noCache !== true
          let raw = ''
          let layout: HotLayout | null = null
          let specs: string[] = []
          const cachedRef = useCache ? cacheRead<{ layout: HotLayout; specs: string[] }>('layout', refKey) : null
          if (cachedRef?.layout) {
            layout = { ...cachedRef.layout, index: position + 1 }
            specs = cachedRef.specs || []
            onEvent(`${label}：命中缓存，跳过拆解（省一次识别）`)
          } else {
            const visionModels = [cfg.visionModel, ...KNOWN_VISION_MODELS]
              .map((item) => String(item || '').trim())
              .filter((item, i, all) => Boolean(item) && all.indexOf(item) === i)
            /*
             * 【2026-11-28 串行改并发】原来是一个一个试：
             *   第 1 个超时 45 秒 → 第 2 个再等 45 秒 → ...
             * 日志实测这一条能白等三四轮（6 张批量里第 1 张就是这么彻底失败的）。
             *
             * 现在：一次并发试最多 VISION_RACE_WIDTH 个模型，**谁先返回可用的就用谁**。
             *   · 正常情况下第一个模型就中，一发命中，耗时和原来一样；
             *   · 某个模型慢/挂时，不用等它超时，别人的结果已经到了 —— 省掉整轮等待。
             * 代价：失败场景多花几次视觉调用。视觉调用比生图便宜得多，
             *       而少等一分钟 + 少丢一张成品，这笔账值得。
             *
             * 宽度设 4（主人 2026-11-28 指定）：候选池 5 个，并发 4 覆盖主流模型，
             * 又不至于一次打太满被上游限流。
             */
            const VISION_RACE_WIDTH = 4
            const raced = await raceVisionModels({
              cfg,
              models: visionModels,
              width: VISION_RACE_WIDTH,
              // 基础拆解提示词 + 【看尺寸】的额外要求（主人 2026-11-14 要求）
              prompt: HOT_LAYOUT_PROMPT + SPEC_READ_INSTRUCTION,
              // 顺序有约定：第 1 张是版式参考图，第 2 张是我们的商品 —— 提示词里就是这么写的。
              images: [refs[position], product],
              temperature: HOT_LAYOUT_TEMPERATURE,
              timeoutMs: HOT_VISION_TIMEOUT_MS,
              baseDir,
              onParse: (rawText) => parseHotLayout(rawText, position + 1),
            })
            layout = raced.layout
            raw = raced.raw
            if (raced.model && raced.model !== visionModels[0]) {
              onEvent(`${label}：${visionModels[0]} 没成，改用 ${raced.model} 拆解成功`)
            }
            // 【看尺寸】把图上读到的规格记下来：① 给模型下硬规则 ② 报给主人核对
            specs = readReferenceSpecs(raw)
            if (layout && useCache) cacheWrite('layout', refKey, { layout, specs })
          }
          // 商品事实（跟参考图无关的那几项）：整批共用一份，防止"第1张说蝴蝶结、第4张说圆角"
          if (layout) {
            const cachedFacts = useCache ? cacheRead<ProductFacts>('product', prodKey) : null
            if (cachedFacts) {
              layout = { ...layout, ...cachedFacts }
            } else if (useCache) {
              cacheWrite('product', prodKey, pickProductFacts(layout))
            }
          }
          if (layout && specs.length) {
            referenceSpecs.push({ index: layout.index, specs })
            onEvent(`${label}：图上读到规格 —— ${specs.join('、')}（已给模型下"不许照抄"的规则）`)
          }
          if (layout) {
            layouts.push(layout)
            if (!detectedBrand && layout.ourBrand) detectedBrand = layout.ourBrand.trim()
            // ⚠️ 流水线里是"一张 layout 单独成卡"，buildHotLayoutCards 会把序号从 1 开始编，
            // 所以这里必须把 index / 标题 改回它在整批里的真实序号，否则报告里每张都写"第 1 张"。
            // 【2026-11-18】以前这里是 brandInput || detectedBrand —— 没给品牌时直接拿
            // 「我们商品图上读到的字样」当成品品牌用。拿供应商白牌图时，那可能是对方的 logo。
            // 现在只认用户明确给的 --brand；图上读到的 detectedBrand 仅进报告供人工核对。
            const built = buildHotLayoutCards([layout], brandInput, sizeInput, { hideSize: request.hideSize === true })[0]
            if (!built) throw new Error('成卡失败')
            // 把"尺寸规矩"追加到两张提示词上（英文那份才是真正发给模型的）
            const ruleEn = buildSpecRule(specs, sizeInput, 'en')
            const ruleZh = buildSpecRule(specs, sizeInput, 'zh')
            if (ruleEn) {
              built.promptEn = `${built.promptEn}\n\n${ruleEn}`
              built.prompt = `${built.prompt}\n\n${ruleZh}`
            }
            const shotLabel = SHOT_LABELS[layout.shot] || ''
            card = {
              ...built,
              index: position + 1,
              key: `hot_${String(position + 1).padStart(2, '0')}_ref${layout.index}`,
              title: `第 ${position + 1} 张 · 复刻参考图 ${layout.index}${shotLabel ? `${layout.shotPart ? `（${layout.shotPart}）` : ''} · ${shotLabel}` : ''}`,
            }
            onEvent(`${label}：拆解完成（版式 ${layout.blocks.length} 块，展示方式 ${layout.shot || '未判定'}）`)
          } else {
            // 【2026-11-18】解析不出来时把模型原始回复的开头留下来：
            // 只说「解析不出来」根本没法查（是截断了？还是回了散文？还是模型跑偏了）。
            const rawHead = String(raw || '').replace(/\s+/g, ' ').slice(0, 240)
            warnings.push(`${label} 拆解结果解析不出来，这张参考图跳过。模型原始回复开头：${rawHead || '(空)'}`)
          }
        } catch (error) {
          warnings.push(`${label} 拆解失败：${errorText(error)}`)
        }
        // 拆解之间给上游留一口气（并发时也保留一点点间隔，避免同时打过去）
        await new Promise((resolve) => setTimeout(resolve, 150))
      }

      if (!card) continue

      const target: HotCopyCardResult = {
        index: card.index,
        title: card.title,
        reference: referenceIndex,
        prompt: preset
          ? preset[position].prompt
          : composeImagePrompt(card, {
            locked: request.locked,
            hasReference: Boolean(refs[referenceIndex - 1]),
            // 爆款复刻送的是 [同行参考图, 我们的商品图] → 我们的商品是第 2 张
            productImageNumber: 2,
          }),
        images: [],
      }
      slotCard[position] = card
      slotResult[position] = target

      if (!request.analyzeOnly) {
        try {
          onEvent(`第 ${card.index} 张：出图中…`)
          const result = await generateImages(cfg, {
            prompt: target.prompt,
            // 顺序和拆解时一致：第 1 张 = 这张卡对应的参考图，第 2 张 = 我们的商品图。
            images: refs[referenceIndex - 1] ? [refs[referenceIndex - 1], product] : [product],
            model: request.model || cfg.imageModel,
            size: request.size,
            n: perCard,
            baseDir,
            onProgress: (message) => onEvent(`第 ${card!.index} 张：${message}`),
          })
          /*
           * 【2026-11-18 新增】可选出图复核（默认关）。
           * 为什么放在这一步：图刚出来、还没交给上层，是最省钱的挂钩点 ——
           * 不合格只重做这一张，其它卡片在各自的 worker 里，不受影响。
           */
          const reviewed = await reviewHotImageWithRetry(cfg, {
            enabled: request.reviewResult === true,
            reference: refs[referenceIndex - 1],
            product,
            generated: result.images,
            // 重做时的输入必须和第一次**完全一致**，否则版式会变，等于白复核
            sourceImages: refs[referenceIndex - 1] ? [refs[referenceIndex - 1], product] : [product],
            prompt: target.prompt,
            model: request.model || cfg.imageModel,
            size: request.size,
            n: perCard,
            baseDir,
            // 默认 0 = 只报告不重做（见 HOT_REVIEW.maxRetry 的说明）；--review-fix 才允许重做一次
            maxRetry: request.reviewFix ? 1 : 0,
            onEvent: (message) => onEvent(`第 ${card.index} 张：${message}`),
          })
          target.images = reviewed.images
          target.review = reviewed.review
          target.retried = reviewed.retried
          for (const warning of reviewed.warnings) warnings.push(`第 ${card.index} 张：${warning}`)
          target.channel = result.channel
          target.taskId = result.taskId
          onEvent(`第 ${card.index} 张：完成（${result.images.length} 张，走 ${result.channel}）`)
        } catch (error) {
          // 单张失败不拖垮整批：其余卡片照常出图，用户能先拿到能用的那几张。
          target.error = errorText(error)
          onEvent(`第 ${card.index} 张：失败 —— ${target.error}`)
        }
      }

      finished += 1
      if (count > 1) onEvent(`进度：${finished}/${count} 张已处理`)
    }
  }

  await Promise.all(Array.from({ length: slider }, () => worker()))

  if (!layouts.length && !preset) {
    // 一张都没成的时候，**必须把原因带出去**：最常见的是「视觉密钥所在分组没有视觉模型」，
    // 而那种情况网关只会回一句 "Service temporarily unavailable"，不解释等于让人无从下手。
    const reason = warnings.length ? `\n- ${warnings.join('\n- ')}` : ''
    const hint = /503|Service temporarily unavailable|capa|no available/i.test(reason)
      ? '\n提示：503「没有可用账号」多半是这两个原因之一：' +
        '\n  ① 视觉密钥所在分组没有视觉模型（生图分组通常就没有）；' +
        '\n  ② 模型名不对 —— 网页版默认的 gemini-3.5-flash 在有些分组里没有；' +
        '\n     本平台实测 gemini-4-argon 更稳（默认就用它）。要查/要换：' +
        '\n     --vision-model <模型名>（或环境变量 SUB2API_VISION_MODEL）'
      : ''
    throw new GatewayError(`所有参考图都没拆解成功，没有可出的图。原因：${reason}${hint}`, 0, 'no_layout')
  }

  // 按原始顺序把成功的挑出来（失败的位置留空，不进结果）
  const cards: OzonScriptCard[] = []
  const results: HotCopyCardResult[] = []
  for (let i = 0; i < count; i += 1) {
    if (slotCard[i] && slotResult[i]) {
      cards.push(slotCard[i] as OzonScriptCard)
      results.push(slotResult[i] as HotCopyCardResult)
    }
  }

  if (request.analyzeOnly) onEvent('analyzeOnly：只拆解 + 成卡，不出图')
  else if (count > 1) onEvent(`全部处理完：成功 ${results.filter((item) => item.images.length).length}/${count} 张`)

  if (referenceSpecs.length) {
    const flat = referenceSpecs.flatMap((item) => item.specs)
    onEvent(`⚠️ 参考图上读到这些规格：${Array.from(new Set(flat)).join('、')}`)
    onEvent('   如果成品里不该出现这些数字，跑的时候加 --product-size「我们的真实尺寸」；没加的话，规则是"这些数字一个都不许出现"。')
  }

  return { layouts, cards, results, warnings, detectedBrand, referenceSpecs }
}

/**
 * 把出图结果落到磁盘：`data:` 开头的转成字节，http 的直接下载。
 * 返回落盘路径（下载失败的写进同一条字符串里，不抛错 —— 一张图下载失败不该毁掉整批）。
 */
/**
 * 下载一张成品图（**带重试**）。
 *
 * 【2026-11-18 实测事故】某次 24 组：工具回报"成功 20/24"，但**磁盘上少 6 张** ——
 * 因为原来下载失败只 push 一条说明字符串、不抛错，上层又只看"有没有出图网址"，
 * 于是"没落盘"被算成了成功。现在：下载失败重试 3 次；上层必须按"文件真的写下来了"判成功。
 */
async function downloadImageOnce(url: string, attempts = 3): Promise<Buffer> {
  let last: unknown = null
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const buf = Buffer.from(await res.arrayBuffer())
      if (!buf.length) throw new Error('空响应')
      return buf
    } catch (error) {
      last = error
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
  throw last instanceof Error ? last : new Error(String(last))
}

/** 把 saveResultImages 的结果拆成"真写下来的文件"和"失败的说明"。 */
export function splitSaved(saved: string[]): { files: string[]; failed: string[] } {
  const files: string[] = []
  const failed: string[] = []
  for (const item of saved) {
    if (item.includes('下载失败')) failed.push(item)
    else files.push(item)
  }
  return { files, failed }
}

/**
 * 按**真实字节**判定图片扩展名。
 *
 * 【2026-11-18 实测】上游有时返回 **WebP**（字节头 RIFF/WEBP）却在地址里写着 .png，
 * 原来一律按 .png 存 → 扩展名撒谎：看图工具按 PNG 解会报错，上架平台也可能不认。
 * 现在按字节判定，存成真实格式的扩展名。
 */
export function imageExt(bytes: Buffer): string {
  if (bytes.length > 12 && bytes.slice(0, 4).toString('ascii') === 'RIFF' && bytes.slice(8, 12).toString('ascii') === 'WEBP') return '.webp'
  if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return '.jpg'
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return '.png'
  if (bytes.length > 3 && bytes.slice(0, 3).toString('ascii') === 'GIF') return '.gif'
  return '.png'
}

export async function saveResultImages(result: HotCopyResult, outDir: string): Promise<string[]> {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const path = await import('node:path')
  const saved: string[] = []
  for (const item of result.results) {
    if (!item.images.length) continue
    const folder = path.join(outDir, `card-${String(item.index).padStart(2, '0')}`)
    await mkdir(folder, { recursive: true })
    for (let i = 0; i < item.images.length; i += 1) {
      const image = item.images[i]
      try {
        const raw = image.startsWith('data:')
          ? Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')
          : await downloadImageOnce(image)
        // 【2026-11-18 主人要求】上游可能给 WebP → **落盘前统一转成 PNG**（OZON 等平台不认 WebP）
        const norm = await normalizeForSave(raw)
        const target = path.join(folder, String(i + 1).padStart(2, '0') + norm.ext)
        await writeFile(target, norm.bytes)
        saved.push(target + (norm.note ? ' ' + norm.note : ''))
      } catch (error) {
        saved.push(`${image}  (下载失败：${error instanceof Error ? error.message : String(error)})`)
      }
    }
  }
  return saved
}

/** 把一次 `runHotCopy` 的结果整理成可直接写盘 / 返回给客户端的报告对象。 */
export function buildReport(result: HotCopyResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    ...extra,
    detectedBrand: result.detectedBrand,
    /** 【看尺寸】每张参考图上读到的规格，给主人核对用 */
    referenceSpecs: result.referenceSpecs,
    warnings: result.warnings,
    layouts: result.layouts,
    cards: result.cards.map((card, position) => ({
      index: card.index,
      title: card.title,
      reference: result.results[position]?.reference,
      prompt: result.results[position]?.prompt,
      images: result.results[position]?.images || [],
      channel: result.results[position]?.channel,
      taskId: result.results[position]?.taskId,
      review: result.results[position]?.review,
      retried: result.results[position]?.retried,
      error: result.results[position]?.error,
    })),
  }
}

export { OZON_SYSTEM_PROMPT_EN }

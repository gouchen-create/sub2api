/**
 * 辰数网关的 HTTP 客户端（技能包自带，不依赖仓库里任何前端代码）。
 *
 * 只用 Node 自带的 fetch / FormData / Blob，没有任何第三方依赖 ——
 * 技能包被单独拷到别的机器上也能直接跑。
 *
 * 覆盖四个端点（和平台网页版「电商改图」调用的是同一组）：
 *   1. POST {base}/v1/chat/completions        视觉模型：拆解参考图版式 / 识别卖点
 *   2. POST {base}/v1/images/edits/async      异步生图（带参考图），返回任务号
 *   3. GET  {base}/v1/images/tasks/{task_id}  轮询异步任务
 *   4. GET  {base}/v1/usage                   查这把密钥的额度 / 余额
 *
 * 为什么优先走异步：同步接口返回的图片要么是上游临时网址、要么是一大段 base64，
 * 刷新就没了；异步通道会把图片转存到平台对象存储，返回可以长期访问的真网址。
 * 平台没开对象存储时（404 async image tasks are not enabled）自动退回同步通道。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { shrinkImage } from './imageCompress.ts'
import {
  LARGE_PAYLOAD_BYTES, avoidedVisionModels, classifyLesson, keyFingerprint, orderKeysByLessons,
  preferredVisionModel, recordLesson, rememberAvoidedVisionModel, rememberPreferredKey, rememberVisionModel,
} from './lessons.ts'

export interface GatewayConfig {
  /** 站点根地址，例如 https://chenshuapi.com（结尾斜杠可有可无） */
  baseUrl: string
  /** 生图密钥：所在分组必须开启「允许生图」 */
  imageKey: string
  /**
   * 视觉密钥：拆解参考图、识别卖点用。
   * 生图分组里通常没有视觉模型，所以允许和 imageKey 不是同一把；不填就退回 imageKey。
   */
  visionKey?: string
  /** 生图模型，默认就是平台网页版那三个里的第一个 */
  imageModel?: string
  /** 视觉模型，默认和平台网页版一致 */
  visionModel?: string
  /**
   * 备用生图密钥 / 备用视觉密钥。
   *
   * 为什么需要：**平台是按"分组"授权的**。codex 自己那把密钥常常只能对话 ——
   * 不能看图（分组没有视觉渠道）、也不能生图（分组没开「允许生图」）。
   * 所以先用 codex 的钥匙试，**试不动就自动退到备用钥匙**，用户不用改任何配置。
   */
  fallbackImageKey?: string
  fallbackVisionKey?: string
}

export const DEFAULT_BASE_URL = 'https://chenshuapi.com'
/** 和网页版一致：生图模型下拉里的默认项 */
export const DEFAULT_IMAGE_MODEL = 'gpt-image-2'
/**
 * 视觉模型默认项。
 *
 * 【2026-11-16 实测修正·第二版】用真实 key 逐个测过（172KB 图片、一句话描述）：
 *   · `gemini-3.5-flash`   → 没有任何渠道提供（网页版默认写的就是它）；
 *   · `gemini-4-argon`     → 渠道里有，但走账号平台不一致，实测 503「没有可用账号」；
 *   · `claude-sonnet-5`    → 200，16.9 秒；
 *   · `gpt-5.4-mini`       → 200，32.4 秒；
 *   · **`gpt-5.6-terra`**  → 200，**6.6 秒（最快）** ← 默认用它
 * 所以默认改成实测最快且走 openai 平台（和账号平台一致）的 `gpt-5.6-terra`；
 * 万一某个站点它也不可用，gateway 会自动往后试候选模型（见 KNOWN_VISION_MODELS），并把能用的那个**记下来**。
 */
// 【2026-11-18 实测】gemini-3.7-flash 拆解 13.7 秒（claude-sonnet-5 35.1s、gemini-4-argon 220s）→ 兜底默认也用最快的
export const DEFAULT_VISION_MODEL = 'gemini-3.7-flash'
/**
 * 视觉模型的"已知候选"（垫底用，按平台实际情况排）。
 * 只会在这个模型报 `模型不在分组里` 时才会往后试，所以顺序不会伤到正常路径。
 */
// 【2026-11-16 实测修正·第二版】顺序 = "实测能用且快 → 慢一点 → 兜底"：
// 6.6s 的 gpt-5.6-terra → 16.9s 的 claude-sonnet-5 → 32.4s 的 gpt-5.4-mini → 老默认值兜底。
// （gemini-4-argon / 3.5-flash 实测都拿不到账号，放最后）
// 【2026-11-18 修】原来末尾挂着 gemini-3.5-flash —— 实测**站点模型清单里没有这个模型**（拉 /v1/models 对过），
// 挂着它只会白白浪费一次候选（每次都要等它失败）。去掉。
// 【2026-11-18 实测（真实素材图，拆解整段提示词）】重新排序，快的放前面（原顺序会先试慢的，白等）：
//   gemini-3.7-flash 13.7s｜gemini-3.8-flash 13.9s｜gemini-4-hydrogen 37.0s｜claude-sonnet-5 35.1s｜
//   gpt-5.6-terra 29.2s｜gpt-5.4-mini 51.6s｜**gemini-4-argon 220.6s、gemini-4-carbon 198.4s（慢到等于废）**
export const KNOWN_VISION_MODELS = ['gemini-3.7-flash', 'gemini-3.8-flash', 'gpt-5.6-terra', 'claude-sonnet-5', 'gemini-4-hydrogen']

/** 和网页版一致：默认出图尺寸（3:4 竖版） */
export const DEFAULT_IMAGE_SIZE = '1200x1600'

/**
 * 默认质量档位：`medium`。
 *
 * 【2026-11-28 主人指定】「只改质量为 medium，其余的不变」。
 *
 * 为什么改：原来请求体里**根本没有 quality 字段**，等于一直吃上游缺省档。
 * 实测（同一组图、同尺寸、各跑两次）：
 *   · 不传 quality → 137s / 158s（平均 147s）
 *   · quality=medium → 110s / 111s（平均 110s）
 * 也就是说**缺省档比 medium 还高**（推测 high），medium 单张快 37 秒、约 25%。
 * 6 张批量按实测 502s 推算，改 medium 后约 400s（8.4 分钟 → 约 6.7 分钟）。
 *
 * 画质代价（已人工比对过）：纹理、文字锐度都还在，但光影层次和水珠高光比缺省档平一档。
 * 电商主图 1200x1600 用 medium 够用；要更精细的个别图，显式传 quality 覆盖即可。
 *
 * 只动这一项：模型、尺寸、并发、提示词、重试策略全部保持原样。
 */
export const DEFAULT_IMAGE_QUALITY = 'medium'

/** 网关返回的业务错误（带着 HTTP 状态码，方便按码分支）。 */
export class GatewayError extends Error {
  readonly status: number
  readonly code: string
  /** 异步生图超时时带上任务号：调用方可以拿它接着查，而不是重新提交一张新图（那会重复扣费）。 */
  readonly taskId?: string
  constructor(message: string, status: number, code = '', taskId?: string) {
    super(message)
    this.name = 'GatewayError'
    this.status = status
    this.code = code
    this.taskId = taskId
  }
}

/** 把任意错误说成人话（日志和报告里都用它，别把原始堆栈丢给主人）。 */
export function errorText(error: unknown): string {
  if (error instanceof GatewayError) {
    return `${error.message}（HTTP ${error.status}${error.code ? ' / ' + error.code : ''}）`
  }
  return error instanceof Error ? error.message : String(error)
}

/** 一张图片的三种给法：本地文件 / http(s) 直链 / 直接给字节。 */
export interface ImageInput {
  /** 本地文件路径（相对路径按 baseDir 解析） */
  file?: string
  /** 图片直链 */
  url?: string
  /** 已经有字节时直接给 */
  bytes?: Uint8Array
}

export function normalizeBaseUrl(raw?: string): string {
  const value = (raw || '').trim() || DEFAULT_BASE_URL
  return value.replace(/\/+$/, '')
}

/**
 * 已经确定"哪把钥匙能用"的记忆：键是 `用途|站点`。
 * 某把钥匙一旦被证伪（分组没这个能力），同一进程里就不必再浪费一次失败调用 ——
 * 视觉请求失败一次要等 20~30 秒，6 张图的批量里重复试是实打实的时间。
 */
const keyMemo = new Map<string, string>()

function uniqueKeys(list: Array<string | undefined>): string[] {
  const out: string[] = []
  for (const item of list) {
    const value = (item || '').trim()
    if (value && !out.includes(value)) out.push(value)
  }
  return out
}

/** 按用途列出要依次尝试的钥匙：主钥匙 → 备用钥匙（已证伪过的只返回胜出者）。 */
function keyCandidates(cfg: GatewayConfig, purpose: 'vision' | 'image'): string[] {
  const memo = keyMemo.get(`${purpose}|${normalizeBaseUrl(cfg.baseUrl)}`)
  if (memo) return [memo]
  if (purpose === 'vision') return uniqueKeys([cfg.visionKey || cfg.imageKey, cfg.fallbackVisionKey, cfg.fallbackImageKey])
  return uniqueKeys([cfg.imageKey, cfg.fallbackImageKey])
}

/** 记住"这个用途该用哪把钥匙"。 */
function rememberKey(cfg: GatewayConfig, purpose: 'vision' | 'image', key: string): void {
  keyMemo.set(`${purpose}|${normalizeBaseUrl(cfg.baseUrl)}`, key)
}

/**
 * 判断一个错误是不是"**这把钥匙/这个分组没这个能力**"（也就是换一把钥匙可能就好了）。
 * 401/403/404、参数被拒、模型不在分组里 —— 都算；网络超时不算（换钥匙也没用）。
 */
export function isCapabilityError(error: unknown): boolean {
  if (!(error instanceof GatewayError)) return false
  if ([400, 401, 403, 404].includes(error.status)) return true
  const text = `${error.code} ${error.message}`.toLowerCase()
  return ['not enabled', 'not supported', 'permission', 'model_not_found', 'invalid_request', 'unauthorized'].some((k) => text.includes(k))
}

function authHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  return { Authorization: `Bearer ${key}`, ...(extra || {}) }
}

function guessMime(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

interface LoadedImage {
  bytes: Uint8Array
  filename: string
  mime: string
}

/** 把任意一种图片给法读成字节（本地读盘 / 直链下载）。 */
export async function loadImage(input: ImageInput, baseDir = process.cwd()): Promise<LoadedImage> {
  if (input.bytes) {
    return { bytes: input.bytes, filename: 'image.png', mime: 'image/png' }
  }
  if (input.file) {
    const full = path.isAbsolute(input.file) ? input.file : path.resolve(baseDir, input.file)
    const bytes = await readFile(full)
    return { bytes: new Uint8Array(bytes), filename: path.basename(full), mime: guessMime(full) }
  }
  if (input.url) {
    const response = await fetch(input.url)
    if (!response.ok) {
      throw new GatewayError(`参考图下载失败 (${response.status}): ${input.url}`, response.status, 'image_download_failed')
    }
    const buffer = new Uint8Array(await response.arrayBuffer())
    const name = path.basename(new URL(input.url).pathname) || 'image.png'
    return { bytes: buffer, filename: name, mime: guessMime(name) }
  }
  throw new GatewayError('图片参数为空：需要 file / url / bytes 之一', 0, 'bad_image_input')
}

/** 视觉接口要 data URL；直链可以原样交给上游自己去下载（省一次下载）。 */
export async function toVisionUrl(
  input: ImageInput,
  baseDir = process.cwd(),
  /** 压过图时把「原图多大 → 压成多大」报给主人（不压就不吭声） */
  onNote?: (message: string) => void,
  /** 这一张允许占多少字节（由 chat() 按张数摊出来；不传就用默认 600KB） */
  maxBytes?: number,
  /** true = 原图直发，一点不压（复核用） */
  raw = false,
): Promise<string> {
  if (input.url && !input.file && !input.bytes) return input.url.trim()
  const loaded = await loadImage(input, baseDir)
  if (raw) return `data:${loaded.mime};base64,${Buffer.from(loaded.bytes).toString('base64')}`
  // 【2026-11-18 修】本地图是转 base64 塞进请求体的，体积要涨约 1/3；
  // 本站网关对超过约 0.9MB 的请求体会直接掐断（见 lessons.ts），所以发之前先压。
  const shrunk = shrinkImage(loaded.bytes, maxBytes ? { maxBytes } : {})
  if (shrunk.note) onNote?.(shrunk.note)
  return `data:${loaded.mime};base64,${Buffer.from(shrunk.bytes).toString('base64')}`
}

async function readError(response: Response): Promise<GatewayError> {
  let message = response.statusText || `HTTP ${response.status}`
  let code = String(response.status)
  try {
    const body: any = await response.json()
    const err = body?.error
    if (err && typeof err === 'object') {
      message = String(err.message || message)
      code = String(err.code || err.type || code)
    } else if (typeof body?.message === 'string') {
      message = body.message
    }
  } catch {
    // 不是 JSON 就保留状态码文案
  }
  return new GatewayError(message, response.status, code)
}

/* ------------------------------------------------------------------ *
 * 1. 视觉 / 对话
 * ------------------------------------------------------------------ */

export interface ChatOptions {
  prompt: string
  images?: ImageInput[]
  model?: string
  temperature?: number
  timeoutMs?: number
  /** 图片路径相对谁解析，默认当前目录 */
  baseDir?: string
  /** 换钥匙时的提示（用户可见，用来解释"为什么用了备用钥匙"） */
  onFallback?: (message: string) => void
  /**
   * **图片不压缩、原样发**（默认 false）。
   *
   * 【2026-11-18 主人要求】出图复核要走"三张一组、不压缩、不拼接、就是原图"，
   * 所以复核那条路打开这个开关：不做等比缩小、不降色深，直接发原始字节。
   */
  rawImages?: boolean
}

/** 调 /v1/chat/completions，返回模型输出的原始文本。 */
export async function chat(cfg: GatewayConfig, options: ChatOptions): Promise<string> {
  const keys = keyCandidates(cfg, 'vision')
  if (!keys.length) throw new GatewayError('缺少视觉密钥（visionKey）', 0, 'missing_key')

  const content: Array<Record<string, unknown>> = [{ type: 'text', text: options.prompt }]
  /*
   * 【2026-11-18】按张数摊「总请求体预算」。
   *
   * 为什么要摊：0.9MB 那一刀是**中转到上游那一段**砍的（实测平台自己收得下 8MB），
   * 而且是忽好忽坏 —— 1.19MB 那次先被掐断、重试才成功。所以不能"每张各压 600KB"了事：
   * 两张图加起来就 1.2MB 了。改成「整包目标 0.9MB × 0.72 的安全系数，按张数平摊」，
   * 单张下限 120KB（再小就真的看不清了）。
   */
  const imageCount = options.images?.length ?? 0
  const promptBytes = Buffer.byteLength(options.prompt, 'utf8')
  const perImageBudget = imageCount
    ? Math.max(120 * 1024, Math.floor((LARGE_PAYLOAD_BYTES * 0.72 - promptBytes - 4096) / imageCount / (4 / 3)))
    : 0
  for (const item of options.images || []) {
    content.push({
      type: 'image_url',
      image_url: {
        url: options.rawImages
          ? await toVisionUrl(item, options.baseDir, options.onFallback, undefined, true)
          : await toVisionUrl(item, options.baseDir, options.onFallback, perImageBudget),
      },
    })
  }

  const base = normalizeBaseUrl(cfg.baseUrl)
  // 模型候选：本次指定的 → **上次学到的** → 已知候选。
  // 只有报"模型不在这个分组里"时才往后试（那种错回得很快，不浪费时间）。
  const avoided = avoidedVisionModels(base)
  const models: string[] = []
  for (const m of [options.model || cfg.visionModel || DEFAULT_VISION_MODEL, preferredVisionModel(base), ...KNOWN_VISION_MODELS]) {
    const value = (m || '').trim()
    if (!value || models.includes(value)) continue
    // ★ 规避：上次在这个站点已经证明不能用的模型，直接跳过，不再白试一次
    if (avoided.includes(value)) {
      options.onFallback?.(`${value} 上次在这个站点用不了，已跳过（要重试就 hotcopy lessons --forget）`)
      continue
    }
    models.push(value)
  }
  // 全被跳过就说明黑名单过期了，清空重来（避免把自己锁死）
  if (!models.length) {
    for (const m of [options.model || cfg.visionModel || DEFAULT_VISION_MODEL, preferredVisionModel(base), ...KNOWN_VISION_MODELS]) {
      const value = (m || '').trim()
      if (value && !models.includes(value)) models.push(value)
    }
  }

  // 请求体多大：网关对超大请求会直接掐断（见 lessons.ts 的实测数字）。
  // 提前算出来，好在这一步就提醒，而不是等 30 秒后才报一句 "fetch failed"。
  const payloadBytes = Buffer.byteLength(JSON.stringify({ model: models[0], messages: [{ role: 'user', content }] }), 'utf8')
  if (payloadBytes > LARGE_PAYLOAD_BYTES) {
    options.onFallback?.(
      `⚠️ 这次请求体约 ${(payloadBytes / 1048576).toFixed(2)} MB（参考图是以 base64 塞进请求里的）；` +
      `本站网关对超过约 0.9MB 的请求可能直接掐断。若失败，请把图片改成**直链**再试。`,
    )
  }

  let lastError: unknown = null
  // 【2026-11-16 修】原来这里写的是 `for (const model of models)`，但下面"重试还超时就换下一个视觉模型"
  // 那段用了 `modelIndex` —— 那个变量根本不存在，走到就抛 ReferenceError、整张参考图丢掉（实测踩中）。
  // 改成带下标的循环 + 标签，让"换下一个模型"真的一次跳到下一个候选。
  /**
   * 上游「账号池被打空」的识别。
   *
   * 【2026-11-18 实测】批量跑 6 张参考图时，同一秒里 6 个识别请求**全部**报
   * `All available accounts exhausted`（HTTP 502）；而事后用同样的图、同样的并发重试全部正常（3~6 秒）。
   * 说明这是**一小段时间的上游容量闪断**。原来的处理是「原地立刻重试一次，还失败就丢掉整张图」，
   * 于是六个请求一起撞死。现在：先等几秒重试一次，还不行就换下一个候选模型。
   */
  const isCapacityError = (message: string): boolean =>
    /accounts exhausted|no available compatible|no available accounts|exhausted/i.test(message)

  modelLoop:
  for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
    const model = models[modelIndex]
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]
      // 瞬时错误（网络抖动 / 上游 5xx）允许**自动重试一次**；能力类错误不重试，直接换钥匙或换模型。
      // 【2026-11-17】单次视觉调用超时 90 秒 → 45 秒：实测某些模型（如 gpt-5.6-terra 遇到大图）会连超两次、白等 3 分钟；
      // 45 秒足够正常调用（实测 claude-sonnet-5 约 17~24 秒），坏的直接快速换下一个候选模型。
      for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 45000)
      try {
        const response = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: authHeaders(key, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ model, temperature: options.temperature ?? 0.3, messages: [{ role: 'user', content }] }),
          signal: controller.signal,
        })
        if (!response.ok) throw await readError(response)
        const body: any = await response.json()
        rememberKey(cfg, 'vision', key)
        rememberPreferredKey(base, 'vision', key)
        // 不是第一个候选才好用的话，说明"第一个模型在这个站点上不行"——记下来，下次直接用这个
        if (model !== models[0]) {
          rememberVisionModel(base, model)
          options.onFallback?.(`视觉模型 ${models[0]} 不可用，已改用 ${model}（已记住，下次直接用）`)
        }
        return String(body?.choices?.[0]?.message?.content || '')
      } catch (error: any) {
        if (error?.name === 'AbortError') {
          const timeoutError = new GatewayError(`视觉模型超过 ${Math.round((options.timeoutMs ?? 45000) / 1000)} 秒没返回`, 0, 'timeout')
          // 【2026-11-14】超时也算"瞬时"：本平台的视觉模型走 Gemini 那条线，本来就时快时慢，
          // 直接判死会让整张参考图丢掉（白等 90 秒）。所以**自动重试一次**。
          lastError = timeoutError
          const clsTimeout = classifyLesson({ stage: 'analyze', status: 0, code: 'timeout', message: timeoutError.message, baseUrl: base, model, key })
          recordLesson({ stage: 'analyze', status: 0, code: 'timeout', message: timeoutError.message, baseUrl: base, model, key, badValue: keyFingerprint(key) })
          if (attempt === 0) {
            options.onFallback?.(`视觉模型超时（${clsTimeout.title}），自动重试一次`)
            continue
          }
          // 【2026-11-16】重试还是超时 → **换下一个候选模型**（4-argon 实测会 90 秒超时，
          // 3.5-flash 3 秒就回；只重试同一个等于白等两个 90 秒）
          if (modelIndex < models.length - 1) {
            options.onFallback?.(`视觉模型 ${model} 超时，换 ${models[modelIndex + 1]} 再试`)
            // 真的换下一个模型（原来写 break 只会跳出重试循环、还在同一个模型上耗）
            continue modelLoop
          }
          throw timeoutError
        }
        lastError = error
        const status = error instanceof GatewayError ? error.status : 0
        const code = error instanceof GatewayError ? error.code : ''
        const message = error instanceof Error ? error.message : String(error)
        // ---- 把错误记成教训：下次直接绕开 ----
        const cls = classifyLesson({ stage: 'analyze', status, code, message, baseUrl: base, model, key, payloadBytes })
        recordLesson({ stage: 'analyze', status, code, message, baseUrl: base, model, key, payloadBytes, badValue: cls.action === 'switch-model' ? model : keyFingerprint(key) })
        // 【2026-11-18】账号池空：先退避重试，再换模型（原地立刻重试必然撞同一窗口）
        if (isCapacityError(message)) {
          if (attempt === 0) {
            options.onFallback?.(`上游账号池暂时空了（${message}），6 秒后重试一次`)
            await new Promise((resolve) => setTimeout(resolve, 6000))
            continue
          }
          if (modelIndex < models.length - 1) {
            options.onFallback?.(`上游账号池仍然没有（${message}），换 ${models[modelIndex + 1]} 再试`)
            break
          }
        }
        if (cls.action === 'retry-once' && attempt === 0) {
          options.onFallback?.(`瞬时错误（${message}），自动重试一次`)
          await new Promise((resolve) => setTimeout(resolve, 3000))
          continue
        }
        /*
         * 【2026-11-18 实测·关键修复】瞬时错误（"Service temporarily unavailable" 这种 503）
         * **重试一次仍然失败时，原来直接 throw** —— 后果是：同一批 20 组全灭，跑了两轮 40/40 全挂，
         * 而当时另外 4 个候选视觉模型明明都可用（实测 claude-sonnet-5 / gpt-5.6-terra /
         * gpt-5.4-mini / gemini-3.5-flash 全通，只有 gemini-4-argon 挂）。
         * 上游每个模型走的是各自的渠道，换一个往往立刻就好 —— 所以补一条：重试过还不行就换下一个模型，
         * 5 个都试完才认输。（这正是 agent 自己吐槽的"重复提交相同任务无法切换模型"。）
         */
        if (cls.action === 'retry-once' && modelIndex < models.length - 1) {
          options.onFallback?.(`瞬时错误（${message}）重试后仍失败，换 ${models[modelIndex + 1]} 再试`)
          continue modelLoop
        }
        if (cls.action === 'switch-model') {
          rememberAvoidedVisionModel(base, model) // 下次直接跳过它
          options.onFallback?.(`模型 ${model} 用不了（${cls.title}），试下一个候选；已记住，下次跳过`)
          break // 换模型
        }
        if (index < keys.length - 1 && (cls.action === 'switch-key' || isCapabilityError(error))) {
          options.onFallback?.(`视觉请求用主钥匙失败（${message}），改用备用钥匙重试（已记住）`)
          continue
        }
        throw error
      } finally {
        clearTimeout(timer)
      }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new GatewayError('视觉请求失败', 0, 'unknown')
}

/* ------------------------------------------------------------------ *
 * 2. 生图（异步优先，同步兜底）
 * ------------------------------------------------------------------ */

export interface GenerateOptions {
  prompt: string
  /** 参考图；有值走 /v1/images/edits，没有走 /v1/images/generations */
  images?: ImageInput[]
  model?: string
  size?: string
  n?: number
  baseDir?: string
  /** 轮询间隔与总上限，默认 3 秒 / 15 分钟（和网页版一致） */
  pollIntervalMs?: number
  pollTimeoutMs?: number
  /**
   * 质量档位：low / medium / high / xhigh / max。
   *
   * 【2026-11-28 新增】原来请求体里**根本没有这个字段**，等于一直用上游缺省值
   * （实测缺省比 medium 更慢，推测 high）。
   * 现在不传时走 `DEFAULT_IMAGE_QUALITY = 'medium'`；要更高画质显式传即可（如 'high'）。
   */
  quality?: string
  onProgress?: (message: string) => void
}

export interface GenerateResult {
  /** 可长期访问的图片地址（或 data: 开头的 base64） */
  images: string[]
  /** 走的哪条通道：async（转存了）还是 sync */
  channel: 'async' | 'sync'
  taskId?: string
}

const ASYNC_DISABLED = 'async image tasks are not enabled'

function isAsyncUnsupported(error: unknown): boolean {
  if (!(error instanceof GatewayError)) return false
  if (error.status !== 404) return false
  const text = `${error.code} ${error.message}`.toLowerCase()
  return text.includes('not enabled') || text.includes('not_enabled') || text.includes(ASYNC_DISABLED)
}

/** 显式要 url 时网关会做「原生图片」选路，没有这个能力的账号会被拒；这时退回 base64。 */
function shouldFallbackToBase64(error: unknown): boolean {
  if (!(error instanceof GatewayError)) return false
  if (![400, 404, 503].includes(error.status)) return false
  const text = `${error.code} ${error.message}`.toLowerCase()
  return ['no available', 'no_available', 'available account', 'capabilit', 'native'].some((k) => text.includes(k))
}

/**
 * 压缩结果缓存：同一个文件（按绝对路径 + 大小 + 修改时间认）只压一次。
 *
 * 【2026-11-28】为什么需要：爆款复刻里**商品图会在每张卡上重复出现**
 * （6 张卡 = 同一个商品图压 6 次 + 传 6 次，占总量 69%）。
 * 压缩本身是 CPU 重活（解码 + 编码），6 次重复压纯属浪费；
 * 缓存后只压一次，后面直接复用字节。
 *
 * 注意这**只省压缩**，不省上传 —— 每张卡仍然要各传一份表单
 * （接口契约就是每次请求各自带图，服务端不会跨请求复用）。
 * 想连上传也省掉，需要先把图传一次拿到可复用 URL，那是另一件事，
 * 先不动接口契约。
 */
const compressedCache = new Map<string, { bytes: Uint8Array; note: string }>()

function cacheKeyOf(input: ImageInput): string {
  if (input.file) return `f:${input.file}`
  if (input.url) return `u:${input.url}`
  return ''
}

function compressCached(
  input: ImageInput,
  loaded: { bytes: Uint8Array },
  key: string,
  maxBytes: number,
): { bytes: Uint8Array; note: string } {
  // 【2026-11-28】缓存键要带预算：不同张数算出的预算不同，
  // 不带就会「1 张时压得小，下次 2 张时直接拿了个过小的」或者反过来超限。
  const cacheKey = key ? `${key}|${maxBytes}` : ''
  if (!cacheKey) return shrinkImage(loaded.bytes, { maxBytes })
  const hit = compressedCache.get(cacheKey)
  if (hit) return { bytes: hit.bytes, note: '' }
  const shrunk = shrinkImage(loaded.bytes, { maxBytes })
  compressedCache.set(cacheKey, { bytes: shrunk.bytes, note: shrunk.note })
  return shrunk
}

/**
 * 构造 multipart 表单（带参考图走这里）。
 *
 * 【2026-11-28 加上传前压缩】真跑实测出来的瓶颈：
 *   6 张卡合计要上传 11.16 MB（商品图 1.28MB 重复传 6 次 + 各张参考图），
 *   日志里"出图中…"到"已提交异步任务"之间等了 44~192 秒，
 *   而且提交是成对出现的（2+6、1+3 几乎同时，4 和 5 各卡近 3 分钟）——
 *   典型的上行带宽排队，不是代码串行。
 *
 * 原来这里直接 `loadImage` 读原图原样上传，一点没压；
 * 而视觉那条链路（toVisionUrl）早就在压了，所以这次是补上生图这条。
 *
 * 压到多少：**单张 600KB**（和视觉链路默认值一致）。
 * 为什么不更狠：生图要复刻商品纹理（EVA 地垫的钻石纹、拉链、缝线），
 * 压太狠会把纹理糊掉，模型照着糊图去复刻，成品也会糊。
 * 600KB@1600px 对商品图是够的，实测 05 那张（擦拭特写）纹理仍然清晰。
 *
 * 只在**超限时**才压：本来就小的图（<600KB）一个字节都不动，
 * 避免无谓的重编码损失。
 */
async function buildForm(options: GenerateOptions, responseFormat: string): Promise<FormData> {
  const form = new FormData()
  form.append('model', options.model || DEFAULT_IMAGE_MODEL)
  form.append('prompt', options.prompt)
  form.append('n', String(options.n ?? 1))
  form.append('size', options.size || DEFAULT_IMAGE_SIZE)
  form.append('response_format', responseFormat)
  // 【2026-11-28】默认 medium（见 DEFAULT_IMAGE_QUALITY 的说明）；调用方显式传就按它来
  form.append('quality', options.quality || DEFAULT_IMAGE_QUALITY)

  /*
   * 【2026-11-28 修 truncated_body】—— 这次是平台那边的报错统计把我揪出来的：
   *   request 400 共 158 次，其中「你的工具 141 次 / 请求体没传全 (truncated_body)」。
   *
   * 根因：网关对请求体有硬上限 `LARGE_PAYLOAD_BYTES = 0.9MB`
   *（lessons.ts 里写着：实测 1.09MB 断、0.48MB 正常）。
   * 我上一版把单张图压到 600KB，看着"很小了"，但**生图一次要带 2 张图**：
   *   512KB（商品图）+ 515KB（参考图）+ 17KB 提示词 + multipart 开销 ≈ **1.05MB → 超限被截断**。
   *
   * 视觉那条链路（chat）早就是**按张数摊预算**的（见 toVisionUrl 附近的 perImageBudget），
   * 生图这条一直没管总上限 —— 这是漏掉的那一半。
   *
   * 现在改成同一套算法：总预算留给图片的部分，除以张数，再扣掉提示词和 multipart 的开销。
   * 下限 120KB：再小商品纹理就糊了（EVA 的钻石纹、走线、拉链头都会看不出来）。
   */
  const images = options.images || []
  const promptBytes = Buffer.byteLength(options.prompt, 'utf8')
  // 0.85 而不是 0.72：multipart 的开销比 JSON 小（只有 boundary 和几个字段头），
  // 留 15% 余量足够，比视觉那条能多给图片一点空间。
  const perImageBudget = images.length
    ? Math.max(
        120 * 1024,
        Math.floor((LARGE_PAYLOAD_BYTES * 0.85 - promptBytes - 8192) / images.length),
      )
    : IMAGE_UPLOAD_MAX_BYTES

  for (const item of images) {
    const loaded = await loadImage(item, options.baseDir)
    const shrunk = compressCached(item, loaded, cacheKeyOf(item), perImageBudget)
    if (shrunk.note) options.onProgress?.(shrunk.note)
    form.append('image', new Blob([shrunk.bytes], { type: loaded.mime }), loaded.filename)
  }
  return form
}

/** 上传前单张允许的最大字节数（生图链路，**仅在不知道张数时兜底**；正常情况下按张数摊算）。 */
const IMAGE_UPLOAD_MAX_BYTES = 600 * 1024

function jsonBody(options: GenerateOptions, responseFormat: string): string {
  return JSON.stringify({
    model: options.model || DEFAULT_IMAGE_MODEL,
    prompt: options.prompt,
    n: options.n ?? 1,
    size: options.size || DEFAULT_IMAGE_SIZE,
    response_format: responseFormat,
    // 【2026-11-28】默认 medium，同 buildForm
    quality: options.quality || DEFAULT_IMAGE_QUALITY,
  })
}

/** 把一次生图响应（同步或异步结果）统一成图片数组。 */
function collectImages(body: any): string[] {
  const data = Array.isArray(body?.data) ? body.data : []
  const list = data
    .map((item: any) => (item?.b64_json ? `data:image/png;base64,${item.b64_json}` : String(item?.url || '')))
    .filter(Boolean)
  if (!list.length && body?.image_url) list.push(String(body.image_url))
  return list
}

async function submitAsync(cfg: GatewayConfig, options: GenerateOptions, key: string): Promise<{ taskId: string; pollUrl: string }> {
  const hasImages = Boolean(options.images?.length)
  const endpoint = hasImages ? '/v1/images/edits/async' : '/v1/images/generations/async'
  // 异步通道下 response_format 不影响结果（平台一律转存后改写网址），固定要 b64_json 少一次中间态。
  const response = await fetch(`${normalizeBaseUrl(cfg.baseUrl)}${endpoint}`, {
    method: 'POST',
    headers: authHeaders(key, hasImages ? undefined : { 'Content-Type': 'application/json' }),
    body: hasImages ? await buildForm(options, 'b64_json') : jsonBody(options, 'b64_json'),
  })
  if (!response.ok) throw await readError(response)
  const body: any = await response.json()
  const taskId = String(body?.task_id || body?.id || '').trim()
  if (!taskId) throw new GatewayError('异步生图没有返回任务号', 202, 'parse_error')
  return { taskId, pollUrl: String(body?.poll_url || `/v1/images/tasks/${taskId}`) }
}

async function pollAsync(cfg: GatewayConfig, task: { taskId: string; pollUrl: string }, options: GenerateOptions, key: string): Promise<string[]> {
  const interval = options.pollIntervalMs ?? 3000
  const deadline = Date.now() + (options.pollTimeoutMs ?? 15 * 60 * 1000)
  const path = task.pollUrl.startsWith('/') ? task.pollUrl : `/v1/images/tasks/${task.taskId}`
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, interval))
    const response = await fetch(`${normalizeBaseUrl(cfg.baseUrl)}${path}`, {
      method: 'GET',
      headers: authHeaders(key),
    })
    if (!response.ok) throw await readError(response)
    const body: any = await response.json()
    const status = String(body?.status || '').trim()
    if (status === 'completed') {
      const images = collectImages(body?.result)
      if (images.length) return images
      throw new GatewayError('异步生图完成，但结果里没有图片', 200, 'parse_error')
    }
    if (status === 'failed') {
      const raw = body?.error
      const message = typeof raw === 'string' ? raw : String(raw?.message || raw?.code || raw?.type || '异步生图任务失败')
      throw new GatewayError(message, Number(body?.http_status) >= 400 ? Number(body.http_status) : 502, 'async_task_failed')
    }
    options.onProgress?.(status === 'pending' || !status ? `任务 ${task.taskId} ${status || 'pending'}…` : `任务 ${task.taskId}: ${status}`)
    if (Date.now() > deadline) {
      // 【2026-11-18 修】超时**不能**当成「瞬时错误」让上层重投：重投 = 再交一张新图 = 重复扣费
      // （原来 15 分钟超时后外层会换模型重试，等于同一张图提交了两次）。
      // 这里把任务号带出去，调用方要么用 resumeImageTask() 接着查同一个任务，要么自己决定。
      throw new GatewayError(
        `等了 ${Math.round((options.pollTimeoutMs ?? 900000) / 60000)} 分钟还没出图，任务可能还在跑` +
        `（任务号 ${task.taskId}；想接着等就调 resumeImageTask，别重新提交）`,
        504,
        'timeout_error',
        task.taskId,
      )
    }
  }
}

/**
 * 轮询超时之后，接着等**同一个**任务。
 *
 * 【为什么有它】2026-11-18 修：以前超时被上层当成「瞬时错误」重新提交，同一张图扣两次费。
 * 现在超时的错误里带着任务号，想接着等就调这个 —— 只查、不提交，不可能重复扣费。
 */
export async function resumeImageTask(
  cfg: GatewayConfig,
  taskId: string,
  options: Partial<GenerateOptions> = {},
): Promise<string[]> {
  const keys = keyCandidates(cfg, 'image')
  if (!keys.length) throw new GatewayError('缺少生图密钥（imageKey）', 0, 'missing_key')
  if (!taskId) throw new GatewayError('缺任务号（taskId）：resumeImageTask 只能用来接着查已经提交过的任务', 0, 'bad_task_id')
  return pollAsync(cfg, { taskId, pollUrl: `/v1/images/tasks/${taskId}` }, { prompt: '', ...options }, keys[0])
}

async function generateSyncOnce(cfg: GatewayConfig, options: GenerateOptions, responseFormat: string, key: string): Promise<string[]> {
  const hasImages = Boolean(options.images?.length)
  const endpoint = hasImages ? '/v1/images/edits' : '/v1/images/generations'
  const response = await fetch(`${normalizeBaseUrl(cfg.baseUrl)}${endpoint}`, {
    method: 'POST',
    headers: authHeaders(key, hasImages ? undefined : { 'Content-Type': 'application/json' }),
    body: hasImages ? await buildForm(options, responseFormat) : jsonBody(options, responseFormat),
  })
  if (!response.ok) throw await readError(response)
  return collectImages(await response.json())
}

/** 生成图片。优先异步（图片转存、给真网址），服务端没开对象存储时自动走同步。 */
/**
 * 生图模型**备选清单**。
 *
 * 【2026-11-16 实测（主人那个全模型渠道）】同一时刻：
 *   gpt-image-2      → ❌ No available compatible accounts
 *   gpt-image-2.5-flare → ❌ Upstream service temporarily unavailable
 *   gpt-image-1.5    → ✅ 21 秒出图
 * 也就是"某个模型上游没有可用账号"是常态。所以**自动换模型**，别让主人白点一次。
 */
// 【2026-11-18 修】原来挂着 gpt-image-1.5 / gpt-image-1 —— 平台模型清单里**已经没有这两个**了，
// 挂在候选里只会白试一次（实测 gpt-image-2 可用）。现在只留平台上真有的。
export const IMAGE_MODEL_FALLBACKS = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']

export async function generateImages(cfg: GatewayConfig, options: GenerateOptions): Promise<GenerateResult> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  // 按"上次学到的"重排：学过能用的那把提到最前，省掉一次必然失败的尝试
  const { ordered: keys, promoted } = orderKeysByLessons(base, 'image', keyCandidates(cfg, 'image'))
  if (!keys.length) throw new GatewayError('缺少生图密钥（imageKey）', 0, 'missing_key')
  if (promoted) options.onProgress?.('按上次学到的：直接用那把能生图的钥匙')

  /**
   * 瞬时错误 = 值得再交一次 / 换个模型试试：
   * 上游 5xx、连接断、任务被上游判失败（"No available compatible accounts" 也走这里）。
   * **400 之类的参数错不换**（换了也没用）。
   */
  /**
   * 图已经生成、但平台没取回来 —— **绝不能重投**。
   *
   * 【2026-11-28 主人排查后补】平台侧 `image_task.go` 里，出图完成后 `uploader.Rewrite()`
   * 要把图从上游**下载到内存**再传到 R2。任何一步失败，它都统一返回同一句
   * `failed to store generated image to object storage`（HTTP 502）。
   * 所以这句话**不代表存储坏了**，实际最常发生在第一步「下载上游原图」：
   *   日志里的真错是 `download image: TLS handshake timeout` / `read image body: context deadline exceeded`，
   *   根因是**服务器晚间跨境出口带宽塌了**（实测同一张 3.2MB 图：服务器 25~52 秒、约 18KB/s，
   *   主人家用宽带 5.3 秒 / 595KB/s；凌晨 2 点传 70MB 只要 9 秒）。
   *
   * 为什么不能当瞬时错误重投：**这时图已经生成过了、钱已经扣了**。
   * 重投 = 再生成一张 = **再扣一次费**，而晚间带宽不会因为重投变好，大概率继续失败。
   * 实测 v5/v6 两轮里这个错出现 5 次，全是「付了钱、没拿到图」。
   * 这和之前 `timeout_error` 的修法是同一个道理（那条注释写着「重投会变成两张图、扣两次费」）。
   *
   * 所以：抛给调用方，说清楚「钱花了、图没回来、别急着重投、等网络好的时候再跑」。
   */
  const isGeneratedButLost = (message: string): boolean =>
    /failed to store generated image|store generated image to object storage/i.test(message)

  const isTransient = (status: number, code: string, message: string): boolean =>
    // 【2026-11-18 修】轮询超时（timeout_error）**不算**瞬时错误。
    // 它表示「图可能已经出了、也可能还在跑」，重投会变成两张图、扣两次费；直接抛给调用方处理。
    // 【2026-11-28 补】「生成完了但没取回来」同理，见 isGeneratedButLost。
    code !== 'timeout_error' &&
    !isGeneratedButLost(message) &&
    (status === 0 ||
      status >= 500 ||
      code === 'async_task_failed' ||
      /fetch failed|econnreset|timeout|temporarily unavailable|no available compatible|502|503|504/i.test(message))

  /*
   * 【2026-11-18 实测·主人报】界面/agent 有可能把**视觉模型**的名字当生图模型传进来，
   * 上游直接 400：`images endpoint requires an image model, got \`gemini-3.7-flash\``（invalid_request_error）。
   * 生图模型名里一定带 "image"（gpt-image-2 / gpt-image-2.5-flare / 2.6-sunburst …），
   * 据此兜底纠正并说明 —— 不让使用者因为"传错一个字段"整张报废。
   */
  // 两个来源都要查：options.model（工具/界面传进来的）和 cfg.imageModel
  //（**CLI 的 --model 是写进 cfg.imageModel 的** —— 第一次只查前者，所以没兜住，实测踩到）
  const requestedModel = String(options.model || cfg.imageModel || '').trim()
  const wanted = requestedModel && !/image/i.test(requestedModel) ? DEFAULT_IMAGE_MODEL : requestedModel || DEFAULT_IMAGE_MODEL
  if (requestedModel && requestedModel !== wanted) {
    options.onProgress?.(`生图模型「${requestedModel}」不是生图模型（名字里没有 image），已自动改用「${wanted}」`)
  }
  const models = [wanted, ...IMAGE_MODEL_FALLBACKS].filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)

  let lastError: unknown = null
  for (const model of models) {
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]
      let nextModel = false
      for (let attempt = 0; attempt < 2 && !nextModel; attempt += 1) {
        try {
          const result = await generateOnce(cfg, { ...options, model }, key)
          rememberKey(cfg, 'image', key)
          rememberPreferredKey(base, 'image', key)
          if (model !== wanted) options.onProgress?.(`生图模型 ${wanted} 用不了，已自动改用 ${model}`)
          return result
        } catch (error) {
          const status = error instanceof GatewayError ? error.status : 0
          const code = error instanceof GatewayError ? error.code : ''
          const message = error instanceof Error ? error.message : String(error)
          const cls = classifyLesson({ stage: 'generate', status, code, message, baseUrl: base, key })
          recordLesson({ stage: 'generate', status, code, message, baseUrl: base, key, badValue: keyFingerprint(key) })
          lastError = error

          // ① 同一把钥匙：等 8 秒再交一次
          if (attempt === 0 && isTransient(status, code, message)) {
            options.onProgress?.(`上游临时不可用（${message.slice(0, 60)}），8 秒后自动重交一次…`)
            await new Promise((resolve) => setTimeout(resolve, 8000))
            continue
          }
          // ② 换钥匙（分组没开生图 / 不吃图片）
          if (index < keys.length - 1 && (cls.action === 'switch-key' || isCapabilityError(error))) {
            options.onProgress?.(`生图用这把钥匙失败（${message}），改用另一把重试`)
            nextModel = false
            break
          }
          // ③ 换模型（这个模型上游没有可用账号）
          if (isTransient(status, code, message) && models.indexOf(model) < models.length - 1) {
            options.onProgress?.(`生图模型 ${model} 现在用不了（${message.slice(0, 50)}），换下一个模型试…`)
            nextModel = true
            break
          }
          /*
           * ④ 【2026-11-28】「图生成完了、平台没取回来」——**不重投，直接抛**，但要说人话。
           *
           * 为什么单独拦一下：这句英文原文 `failed to store generated image to object storage`
           * 看起来像"存储坏了"，实际上图已经生成并扣过费了，只是平台没能把它从上游下载回来
           *（晚间跨境带宽问题，见 isGeneratedButLost 的注释）。
           * 不解释的话，使用者会以为重跑一次就好，结果**每跑一次扣一次钱、还是拿不到图**。
           */
          if (isGeneratedButLost(message)) {
            throw new GatewayError(
              '图已经生成出来了，但平台没能把它取回来（这是服务器出口带宽问题，不是你的参数错）。' +
                '**这次的钱已经扣了，不要急着重跑** —— 重跑会再扣一次费，而且大概率还是失败。' +
                '建议避开晚间高峰（20:00 之后最容易出这个问题），或者稍等重试。' +
                `原始报错：${message}`,
              status,
              'generated_but_lost',
            )
          }
          throw error
        }
      }
      if (nextModel) break
    }
  }
  throw lastError instanceof Error ? lastError : new GatewayError('生图失败', 0, 'unknown')
}

/** 用指定的这一把钥匙跑一次生图（异步优先，同步兜底）。 */
async function generateOnce(cfg: GatewayConfig, options: GenerateOptions, key: string): Promise<GenerateResult> {
  try {
    const task = await submitAsync(cfg, options, key)
    options.onProgress?.(`已提交异步任务 ${task.taskId}`)
    const images = await pollAsync(cfg, task, options, key)
    return { images, channel: 'async', taskId: task.taskId }
  } catch (error) {
    if (!isAsyncUnsupported(error)) throw error
    options.onProgress?.('服务端没开异步生图，退回同步通道')
  }
  try {
    return { images: await generateSyncOnce(cfg, options, 'url', key), channel: 'sync' }
  } catch (error) {
    if (!shouldFallbackToBase64(error)) throw error
    return { images: await generateSyncOnce(cfg, options, 'b64_json', key), channel: 'sync' }
  }
}

/* ------------------------------------------------------------------ *
 * 3. 额度查询
 * ------------------------------------------------------------------ */

/** 查这把密钥的额度 / 余额（GET /v1/usage，平台给 CC Switch 用的那个接口）。 */
export async function fetchUsage(cfg: GatewayConfig): Promise<any> {
  const keys = keyCandidates(cfg, 'image')
  if (!keys.length) throw new GatewayError('缺少密钥', 0, 'missing_key')
  let lastError: unknown = null
  for (const key of keys) {
    const response = await fetch(`${normalizeBaseUrl(cfg.baseUrl)}/v1/usage`, {
      method: 'GET',
      headers: authHeaders(key),
    })
    if (response.ok) return response.json()
    lastError = await readError(response)
  }
  throw lastError instanceof Error ? lastError : new GatewayError('查询额度失败', 0, 'unknown')
}

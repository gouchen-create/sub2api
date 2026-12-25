/**
 * 文生图：**只给一句话，直接出图**（没有商品图、没有参考图）。
 *
 * 走平台的 `/v1/images/generations`（异步优先、失败退同步），和网页版「单张生图」同一条路。
 * 注意：**没有参考图就没有"商品一致性锁定"** —— 出来的是纯想象图，不是你的商品。
 * 要"必须是这件商品"，请用 爆款复刻（有同行图）或 套图（有商品图）。
 */
import { errorText, generateImages, type GatewayConfig } from './gateway.ts'
import { NO_CHINESE_TAIL } from './hotcopy.ts'

export interface Text2ImageRequest {
  /** 提示词（必填）。写俄语或英语效果都比中文好 */
  prompt: string
  /** 出几张，默认 1 */
  n?: number
  model?: string
  size?: string
  /** 是否在结尾追加「图上不许出现汉字」的硬规则，默认追加 */
  noChineseRule?: boolean
}

export interface Text2ImageResult {
  images: string[]
  channel: 'async' | 'sync'
  taskId?: string
  /** 真正发出去的提示词（出图不满意先看它） */
  prompt: string
}

export async function runText2Image(
  cfg: GatewayConfig,
  request: Text2ImageRequest,
  onEvent: (message: string) => void = () => {},
): Promise<Text2ImageResult> {
  const body = (request.prompt || '').trim()
  if (!body) throw new Error('文生图必须给提示词（prompt）')
  const prompt = request.noChineseRule === false ? body : `${body}${NO_CHINESE_TAIL}`
  try {
    onEvent('文生图：出图中…')
    const out = await generateImages(cfg, {
      prompt,
      model: request.model || cfg.imageModel,
      size: request.size,
      n: Math.max(1, Math.min(request.n ?? 1, 4)),
      onProgress: (message) => onEvent(`文生图：${message}`),
    })
    onEvent(`文生图完成：${out.images.length} 张`)
    return { images: out.images, channel: out.channel, taskId: out.taskId, prompt }
  } catch (error) {
    throw new Error(`文生图失败：${errorText(error)}`)
  }
}

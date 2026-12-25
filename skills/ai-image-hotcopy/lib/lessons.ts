/**
 * 教训库：**让错误被记住，下次自动绕开**。
 *
 * 想解决的问题：同一个坑不该踩第二次。比如
 *   · 这个站点的视觉模型叫 `gemini-4-argon`，网页版默认的 `gemini-3.5-flash` 根本不存在 → 404
 *   · codex 那把密钥的分组不接受图片输入 → 400
 *   · 某把密钥的分组没开「允许生图」 → 403
 * 这些错误**形状是固定的**，完全可以"见过一次就记住"，下次直接走对的那条路，
 * 而不是每次都先失败一次、白等 20~30 秒。
 *
 * 存哪：`~/.chenshu-image/lessons.json`
 *   - 只存**错误的形状、人话原因、规避动作**，以及"学到的好值"（模型名 / 密钥指纹）
 *   - **绝不存密钥原文**：密钥只存前 8 位哈希（用来区分"是哪一把"）
 *
 * 怎么用：
 *   1. 出错 → `recordLesson()` 记一条（次数 +1）
 *   2. 下次开跑前 → `preferredVisionModel()` / `orderKeys()` 直接用学到的路
 *   3. 想看看学到了什么 / 忘掉某条 → CLI：`hotcopy lessons [--forget <id>]`
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export type LessonStage = 'analyze' | 'generate' | 'agent'

/** 超过这个大小的请求体，本站网关会掐断（实测 1.09MB 断、0.48MB 正常）——留点余量取 0.9MB。 */
export const LARGE_PAYLOAD_BYTES = 0.9 * 1024 * 1024
export type LessonAction = 'switch-model' | 'switch-key' | 'retry-once' | 'warn'

export interface Lesson {
  /** 稳定 id：`stage|签名` */
  id: string
  stage: LessonStage
  /** 归一化后的错误形状，例如 `404:模型不在分组里` */
  signature: string
  /** 人话：这是什么错 */
  title: string
  /** 为什么会这样 */
  cause: string
  /** 该怎么绕开 */
  fix: string
  action: LessonAction
  count: number
  firstSeen: string
  lastSeen: string
  baseUrl: string
  /** 触发这条教训的那个值（模型名，或密钥指纹） */
  badValue?: string
  /** 学到的可用值（模型名 或 密钥指纹） */
  goodValue?: string
}

interface LessonFile {
  lessons: Record<string, Lesson>
  /** 站点级"学到的可用值" */
  preferred: Record<string, { visionModel?: string; imageKeyFp?: string; visionKeyFp?: string; agentModel?: string }>
  /** 站点级"**已知不能用**的视觉模型"——下次直接跳过，不再白试一次 */
  avoidedModels: Record<string, string[]>
}

export function lessonsHome(): string {
  const fromEnv = (process.env.CHENSHU_IMAGE_HOME || '').trim()
  return fromEnv || path.join(os.homedir(), '.chenshu-image')
}

function lessonsFile(): string {
  return path.join(lessonsHome(), 'lessons.json')
}

/** 密钥指纹：只留前 8 位哈希，绝不落原文。 */
export function keyFingerprint(key?: string): string {
  const value = (key || '').trim()
  if (!value) return ''
  return 'k' + createHash('sha256').update(value).digest('hex').slice(0, 8)
}

function readFileSafe(): LessonFile {
  try {
    const raw = readFileSync(lessonsFile(), 'utf8')
    const data = JSON.parse(raw) as LessonFile
    return {
      lessons: data.lessons && typeof data.lessons === 'object' ? data.lessons : {},
      preferred: data.preferred && typeof data.preferred === 'object' ? data.preferred : {},
      avoidedModels: data.avoidedModels && typeof data.avoidedModels === 'object' ? data.avoidedModels : {},
    }
  } catch {
    return { lessons: {}, preferred: {}, avoidedModels: {} }
  }
}

function writeFileSafe(data: LessonFile): void {
  try {
    mkdirSync(lessonsHome(), { recursive: true })
    writeFileSync(lessonsFile(), JSON.stringify(data, null, 2), 'utf8')
  } catch {
    // 记不下来也不该影响出图
  }
}

export function listLessons(): Lesson[] {
  const data = readFileSafe()
  return Object.values(data.lessons).sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1))
}

export function forgetLesson(id: string): boolean {
  const data = readFileSafe()
  if (!(id in data.lessons)) return false
  delete data.lessons[id]
  writeFileSafe(data)
  return true
}

export function forgetAllLessons(): void {
  writeFileSafe({ lessons: {}, preferred: {}, avoidedModels: {} })
}

/** 记下"这个站点上这个视觉模型不能用" → 下次直接跳过它。 */
export function rememberAvoidedVisionModel(baseUrl: string, model: string): void {
  const value = (model || '').trim()
  if (!value) return
  const data = readFileSafe()
  const list = data.avoidedModels[baseUrl] || []
  if (!list.includes(value)) list.push(value)
  data.avoidedModels[baseUrl] = list
  writeFileSafe(data)
}

/** 这个站点上已知不能用的视觉模型。 */
export function avoidedVisionModels(baseUrl: string): string[] {
  const data = readFileSafe()
  return data.avoidedModels[baseUrl] || []
}

/* ------------------------------------------------------------------ *
 * 错误 → 教训
 * ------------------------------------------------------------------ */

export interface LessonInput {
  stage: LessonStage
  status: number
  code?: string
  message: string
  baseUrl: string
  model?: string
  key?: string
  /** 这次请求体多大（字节）。用来区分"大请求被网关掐断"和普通网络抖动 */
  payloadBytes?: number
}

/**
 * 把一个错误**认成哪一类**。
 *
 * 这里的关键不是"把错误原样存下来"，而是**归一化**：同一类错误不管文案怎么变，
 * 都落到同一条教训上（例如 404 + "not supported by any configured account" = 模型不在分组里）。
 */
export function classifyLesson(input: LessonInput): {
  signature: string
  title: string
  cause: string
  fix: string
  action: LessonAction
} {
  const text = `${input.code || ''} ${input.message}`.toLowerCase()
  const bigPayload = (input.payloadBytes || 0) > LARGE_PAYLOAD_BYTES
  // 【实测 2026-11-12】把两张商品图（约 1.1MB）塞进 /v1/chat/completions，
  // 网关会直接掐连接（UND_ERR_SOCKET "other side closed"）；只发一张 0.48MB 是正常的。
  // 这不是"网络抖动"，重试没用 —— 得换条路（图片直链 / 压小图）。
  if (bigPayload && /fetch failed|other side closed|socket|econnreset|aborted/.test(text)) {
    return {
      signature: '大请求被网关掐断',
      title: `请求体太大（${( (input.payloadBytes||0) /1048576).toFixed(2)} MB），网关把连接掐了`,
      cause: '参考图是以 data URL 直接塞进请求体的；本站网关对超过约 0.9MB 的请求会断连（实测）',
      fix: '把参考图/商品图改成**图片直链**（http 链接原样交给上游去下载），或先把图压小再传',
      action: 'warn',
    }
  }
  if (/not supported by any configured account|model_not_found|model not found|404/.test(text) && /model|模型/.test(text)) {
    return {
      signature: '404:模型不在这个分组里',
      title: '这个模型在这个分组里没有可用账号',
      cause: '密钥所在分组没挂这个模型对应的渠道（本平台的视觉模型是 gemini-4-argon，网页版默认的 gemini-3.5-flash 根本不存在）',
      fix: '换一个该分组真有的模型（见 /v1/models），并把它记下来下次直接用',
      action: 'switch-model',
    }
  }
  if (/not enabled for this group|image generation is not enabled/.test(text)) {
    return {
      signature: '403:分组没开允许生图',
      title: '这把密钥所在分组没开「允许生图」',
      cause: '平台的分组开关没打开（或开了但没绑出图账号）',
      fix: '换用一把生图分组里的密钥（走备用钥匙），或去后台把该分组的「允许生图」打开',
      action: 'switch-key',
    }
  }
  if (/请求参数不正确|invalid_request/.test(text)) {
    return {
      signature: '400:这个分组不接受图片输入',
      title: '这个分组不接受图片输入（视觉）',
      cause: 'codex 这类纯文本分组的上游不认 image_url 字段',
      fix: '改用一把能看图的密钥（走备用视觉钥匙）',
      action: 'switch-key',
    }
  }
  if (/unauthorized|401|invalid api key|鉴权失败/.test(text)) {
    return {
      signature: '401:密钥无效',
      title: '密钥无效或已过期',
      cause: '密钥被删/被改/复制少了几位',
      fix: '换一把有效密钥',
      action: 'warn',
    }
  }
  if (
    input.status === 502 || input.status === 503 ||
    /timeout|超时|temporarily unavailable|fetch failed|econnreset|econnrefused|enotfound|eai_again|socket hang up|network/.test(text)
  ) {
    return {
      signature: '5xx:上游瞬时抖动',
      title: '上游瞬时不可用（不是你的错）',
      cause: '上游网关抖动或慢',
      fix: '等几秒重试一次；单张失败不该拖垮整批',
      action: 'retry-once',
    }
  }
  return {
    signature: `${input.status || 0}:未分类错误`,
    title: '未分类的错误',
    cause: input.message.slice(0, 160),
    fix: '看完整报错再定；同类再出现会归到这条下面',
    action: 'warn',
  }
}

/** 记一条教训（同类会累加次数，不会重复堆）。 */
export function recordLesson(input: LessonInput & { badValue?: string; goodValue?: string }): Lesson {
  const cls = classifyLesson(input)
  const id = `${input.stage}|${cls.signature}`
  const data = readFileSafe()
  const now = new Date().toISOString()
  const existing = data.lessons[id]
  const lesson: Lesson = {
    id,
    stage: input.stage,
    signature: cls.signature,
    title: cls.title,
    cause: cls.cause,
    fix: cls.fix,
    action: cls.action,
    count: (existing?.count || 0) + 1,
    firstSeen: existing?.firstSeen || now,
    lastSeen: now,
    baseUrl: input.baseUrl,
    badValue: input.badValue ?? existing?.badValue,
    goodValue: input.goodValue ?? existing?.goodValue,
  }
  data.lessons[id] = lesson
  writeFileSafe(data)
  return lesson
}

/* ------------------------------------------------------------------ *
 * Agent 自己的教训：**它这一轮做错了什么、下次怎么改**
 *
 * 【2026-11-16 主人问「他是否可以记住每次犯的错误并避免」】
 * 网关层的错（模型不在分组、分组不能生图…）上面那套已经会自动学。
 * 这里补的是**Agent 行为层的错**：多组没一次传完、参数没给全、同一个工具反复调…
 * 这些没有 HTTP 状态码，只能靠"看这一轮的行为"判出来（见 lib/agent.ts 的 detectMistakes）。
 * 记下来之后，**下一轮开始前会写进系统提示词**——这就是"记住并避免"。
 * ------------------------------------------------------------------ */

export interface AgentLessonInput {
  /** 稳定的错误形状，例如 agent|多组没一次传完 */
  signature: string
  title: string
  cause: string
  fix: string
}

/** 记一条 Agent 行为教训（同类累加，不重复堆）。 */
export function recordAgentLesson(input: AgentLessonInput, baseUrl = ''): Lesson {
  const id = `agent|${input.signature}`
  const data = readFileSafe()
  const now = new Date().toISOString()
  const existing = data.lessons[id]
  const lesson: Lesson = {
    id,
    stage: 'agent',
    signature: input.signature,
    title: input.title,
    cause: input.cause,
    fix: input.fix,
    action: 'warn',
    count: (existing?.count || 0) + 1,
    firstSeen: existing?.firstSeen || now,
    lastSeen: now,
    baseUrl,
  }
  data.lessons[id] = lesson
  writeFileSafe(data)
  return lesson
}

/** 取 Agent 行为教训（按见得多的排前面），给系统提示词用。 */
export function agentLessons(limit = 8): Lesson[] {
  return listLessons()
    .filter((l) => l.stage === 'agent')
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
}

/** 拼成一段"你已经踩过这些坑"的话（没有就返回空串）。 */
export function describeAgentLessons(limit = 8): string {
  const items = agentLessons(limit)
  if (!items.length) return ''
  return items.map((l) => `- ${l.title}（见过 ${l.count} 次）→ ${l.fix}`).join('\n')
}

/* ------------------------------------------------------------------ *
 * 学到的"好值"：下次直接用
 * ------------------------------------------------------------------ */

function preferredFor(baseUrl: string): { visionModel?: string; imageKeyFp?: string; visionKeyFp?: string; agentModel?: string } {
  const data = readFileSafe()
  return data.preferred[baseUrl] || {}
}

/** 这个站点上"上次能用的视觉模型"。 */
export function preferredVisionModel(baseUrl: string): string | undefined {
  return preferredFor(baseUrl).visionModel
}

/** 这个站点上"上次能用的对话模型"（Agent 用）。 */
export function preferredAgentModel(baseUrl: string): string | undefined {
  return preferredFor(baseUrl).agentModel
}

/** 记住这个站点上能用的对话模型。 */
export function rememberAgentModel(baseUrl: string, model: string): void {
  if (!model) return
  const data = readFileSafe()
  const slot = data.preferred[baseUrl] || {}
  slot.agentModel = model
  data.preferred[baseUrl] = slot
  writeFileSafe(data)
}

/** 记住这个站点上能用的视觉模型。 */
export function rememberVisionModel(baseUrl: string, model: string): void {
  const data = readFileSafe()
  const slot = data.preferred[baseUrl] || {}
  slot.visionModel = model
  data.preferred[baseUrl] = slot
  writeFileSafe(data)
}

/** 记住"这个用途该用哪把钥匙"（只存指纹）。 */
export function rememberPreferredKey(baseUrl: string, purpose: 'image' | 'vision', key: string): void {
  const fp = keyFingerprint(key)
  if (!fp) return
  const data = readFileSafe()
  const slot = data.preferred[baseUrl] || {}
  if (purpose === 'image') slot.imageKeyFp = fp
  else slot.visionKeyFp = fp
  data.preferred[baseUrl] = slot
  writeFileSafe(data)
}

/**
 * 按"上次学到的"重排钥匙顺序：把学过能用的那把提到最前。
 * 只说"优先"，不会把别的钥匙删掉 —— 万一那把又不能用了，还能退回去。
 */
export function orderKeysByLessons(baseUrl: string, purpose: 'image' | 'vision', keys: string[]): { ordered: string[]; promoted?: string } {
  const pref = preferredFor(baseUrl)
  const wantFp = purpose === 'image' ? pref.imageKeyFp : pref.visionKeyFp
  if (!wantFp) return { ordered: keys }
  const idx = keys.findIndex((k) => keyFingerprint(k) === wantFp)
  if (idx <= 0) return { ordered: keys }
  const ordered = [...keys]
  const [hit] = ordered.splice(idx, 1)
  ordered.unshift(hit)
  return { ordered, promoted: wantFp }
}

/** 给人看的一句话总结（doctor / 日志里用）。 */
/** 被拉黑的模型（给 CLI/日志用）。 */
export function describeAvoided(): string[] {
  const data = readFileSafe()
  return Object.entries(data.avoidedModels).flatMap(([base, list]) => list.map((m) => `${m}（${base}）`))
}

export function describeLessons(limit = 3): string[] {
  // 只列**网关层**的教训（analyze/generate）；agent 行为层的由 describeAgentLessons 单独给，
  // 否则系统提示词里同一条会出现两遍。
  return listLessons()
    .filter((l) => l.stage !== 'agent')
    .slice(0, limit)
    .map((l) => `[${l.stage}] ${l.title}（见过 ${l.count} 次）→ ${l.fix}`)
}

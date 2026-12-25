/**
 * 能力自检（doctor）—— 回答一个问题：**现在这把钥匙到底能不能跑完整流程？**
 *
 * 三项能力是分开的，缺哪一项要能一句话说清：
 *   1. 对话（文本）      —— 有的分组只给这个
 *   2. **图片输入（视觉）** —— 拆解参考图要用它
 *   3. **生图**           —— 出成图要用它
 *
 * 平台目前是按**分组**授权的，所以经常出现「文本能跑、生图 403」「视觉 404」的情况。
 * 这个自检就是把这些错误翻译成人话 + 告诉你该去哪儿开。
 */
import { chat, generateImages, normalizeBaseUrl, GatewayError } from './gateway.ts'
import type { GatewayConfig } from './gateway.ts'
import { describeAvoided, describeLessons } from './lessons.ts'
import { keyFingerprint } from './lessons.ts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export interface ProbeResult {
  ok: boolean
  status?: number
  ms: number
  detail?: string
  hint?: string
}

export interface CapabilityReport {
  baseUrl: string
  keyMasked: string
  keySource: string
  baseSource: string
  codexHome?: string
  textModel: string
  visionModel: string
  usage?: { ok: boolean; mode?: string; planName?: string; remaining?: number; detail?: string }
  text: ProbeResult
  vision: ProbeResult
  image: ProbeResult & { skipped?: boolean }
  /** 一句话总结 */
  verdict: string
}

const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AGtE0N1AAAAAElFTkSuQmCC'

function classify(error: unknown): { detail: string; hint: string; status?: number } {
  if (error instanceof GatewayError) {
    const text = `${error.code} ${error.message}`
    if (/not enabled for this group|Image generation is not enabled/i.test(text)) {
      return {
        status: error.status,
        detail: error.message,
        hint: '这把密钥所在**分组没开「允许生图」** → 后台「分组管理」→ 打开该分组的「允许生图」，并给分组绑一个出图账号',
      }
    }
    if (/is not supported by any configured account in this group|model_not_found/i.test(text)) {
      return {
        status: error.status,
        detail: error.message,
        hint: '这个**分组里没有这个模型的账号** → 要么换模型（--vision-model），要么给分组挂上对应渠道',
      }
    }
    if (/请求参数不正确|invalid_request/i.test(text) && /image/i.test(text + ' image')) {
      return {
        status: error.status,
        detail: error.message,
        hint: '这个**分组不接受图片输入**（codex 用的分组通常是纯文本）→ 给该分组挂一个支持视觉的渠道，或另配一把视觉密钥 SUB2API_VISION_KEY',
      }
    }
    if (error.status === 401) return { status: 401, detail: error.message, hint: '密钥无效/过期 → 重新生成密钥' }
    if (error.status === 403) return { status: 403, detail: error.message, hint: '无权限：分组未开通该能力' }
    if (error.status === 0 && error.code === 'timeout') return { detail: error.message, hint: '超时：上游慢，重试一次' }
    return { status: error.status, detail: error.message, hint: '' }
  }
  return { detail: error instanceof Error ? error.message : String(error), hint: '' }
}

async function probe(name: string, fn: () => Promise<unknown>): Promise<ProbeResult> {
  const t0 = Date.now()
  try {
    await fn()
    return { ok: true, ms: Date.now() - t0 }
  } catch (error) {
    const { detail, hint, status } = classify(error)
    return { ok: false, status, ms: Date.now() - t0, detail, hint }
  }
}

export interface DoctorOptions {
  /** 真的去调一次生图（会产生费用，默认不调） */
  probeImage?: boolean
  timeoutMs?: number
  /**
   * 缓存有效期（毫秒）。默认 6 小时。
   *
   * 【2026-11-16 主人要求】自检一次要 20 秒左右（文本 + 看图两次模型调用），
   * 而且同一台机器同一天结果基本不变 —— 所以**同一天不重复自检**，直接读缓存。
   * 传 0 = 强制真跑（换了钥匙、改了分组、出了怪问题再用）。
   */
  maxAgeMs?: number
  /** 强制忽略缓存 */
  force?: boolean
}

/* ---------------- 自检缓存 ---------------- */

function cacheFile(): string {
  const home = (process.env.CHENSHU_IMAGE_HOME || '').trim() || path.join(os.homedir(), '.chenshu-image')
  return path.join(home, 'capability-cache.json')
}

interface CacheEntry { at: string; baseUrl: string; keyFp: string; report: CapabilityReport }

function readCache(cfg: GatewayConfig, maxAgeMs: number): CapabilityReport | null {
  try {
    const raw = readFileSync(cacheFile(), 'utf8')
    const data = JSON.parse(raw) as { entries?: CacheEntry[] }
    const keyFp = keyFingerprint(cfg.imageKey)
    const hit = (data.entries || []).find((e) => e.baseUrl === cfg.baseUrl && e.keyFp === keyFp)
    if (!hit) return null
    if (Date.now() - new Date(hit.at).getTime() > maxAgeMs) return null
    return { ...hit.report, verdict: `${hit.report.verdict}（来自缓存 ${hit.at.slice(11, 16)}，要重测说"强制自检"）` }
  } catch {
    return null
  }
}

function writeCache(cfg: GatewayConfig, report: CapabilityReport): void {
  try {
    const home = path.dirname(cacheFile())
    mkdirSync(home, { recursive: true })
    let entries: CacheEntry[] = []
    if (existsSync(cacheFile())) {
      try { entries = (JSON.parse(readFileSync(cacheFile(), 'utf8')) as { entries?: CacheEntry[] }).entries || [] } catch { entries = [] }
    }
    const keyFp = keyFingerprint(cfg.imageKey)
    entries = entries.filter((e) => !(e.baseUrl === cfg.baseUrl && e.keyFp === keyFp))
    entries.push({ at: new Date().toISOString(), baseUrl: cfg.baseUrl, keyFp, report })
    writeFileSync(cacheFile(), JSON.stringify({ entries: entries.slice(-20) }, null, 2), 'utf8')
  } catch {
    // 缓存写不进去不影响自检本身
  }
}

export async function probeCapabilities(
  cfg: GatewayConfig,
  meta: { keyMasked: string; keySource: string; baseSource: string; codexHome?: string },
  options: DoctorOptions = {},
): Promise<CapabilityReport> {
  const base = normalizeBaseUrl(cfg.baseUrl)
  const timeout = options.timeoutMs ?? 90000

  // 缓存命中就别再花 20 秒（除非明确要求强制、或要求真的试生图）
  if (!options.force && !options.probeImage) {
    const cached = readCache(cfg, options.maxAgeMs ?? 6 * 60 * 60 * 1000)
    if (cached) return cached
  }

  // 1) 额度
  let usage: CapabilityReport['usage']
  try {
    const res = await fetch(`${base}/v1/usage`, { headers: { Authorization: `Bearer ${cfg.imageKey}` } })
    if (res.ok) {
      const d: any = await res.json()
      usage = { ok: true, mode: d?.mode, planName: d?.planName, remaining: d?.remaining }
    } else {
      usage = { ok: false, detail: `HTTP ${res.status}` }
    }
  } catch (error) {
    usage = { ok: false, detail: error instanceof Error ? error.message : String(error) }
  }

  // 2) 文本对话（顺便验证这把钥匙"活着"）
  const text = await probe('text', () =>
    chat(cfg, { prompt: '回复两个字：可以', model: cfg.visionModel, temperature: 0, timeoutMs: timeout }),
  )

  // 3) 图片输入（视觉）—— 拆解参考图要用
  const vision = await probe('vision', () =>
    chat(cfg, {
      prompt: '这张图是什么颜色？只回一个词。',
      model: cfg.visionModel,
      temperature: 0,
      timeoutMs: timeout,
      images: [{ bytes: Buffer.from(TINY_PNG, 'base64') }],
    }),
  )

  // 4) 生图（默认不真调，避免花钱）
  let image: CapabilityReport['image'] = { ok: false, ms: 0, skipped: true, hint: '默认不真调生图（会花钱）；加 --probe-image 才会试' }
  if (options.probeImage) {
    const t0 = Date.now()
    try {
      // 走 generateImages（而不是裸 fetch）：这样**备用钥匙的自动回退**也会生效，
      // 跟真实出图完全同一条路；能通过就说明整条链路可用。
      await generateImages(cfg, {
        prompt: 'a plain red square, flat flat colour, no text',
        model: cfg.imageModel,
        n: 1,
        size: '1024x1024',
        onProgress: () => {},
      })
      image = { ok: true, ms: Date.now() - t0, hint: '生图可用（注意：这一次真的出图了）' }
    } catch (error) {
      const { detail, hint, status } = classify(error)
      image = { ok: false, status, ms: Date.now() - t0, detail, hint }
    }
  }

  const usedFallback = Boolean(cfg.fallbackVisionKey || cfg.fallbackImageKey)
  const fallbackNote = usedFallback ? '（其中缺的能力已自动改用**备用钥匙**；若给该分组开通能力，就能只用 codex 那一把）' : ''
  let verdict: string
  if (!text.ok) verdict = '❌ 连文本对话都不通：先解决这把密钥（无效 / 分组没有对话渠道）'
  else if (vision.ok && image.ok) verdict = `✅ 三项全通：拆解 + 出图都能用${usedFallback ? '（含备用钥匙）' : '这一把钥匙'}${fallbackNote}`
  else if (image.skipped && vision.ok) verdict = '🟡 文本与视觉可用；生图没测（加 --probe-image）'
  else if (!vision.ok && image.ok) verdict = `🟠 能出图、不能看图：拆解那一步做不了（爆款复刻需要看图）${fallbackNote}`
  else if (vision.ok && !image.ok) verdict = `🟠 能看图、不能出图：需要给这个分组开「允许生图」${fallbackNote}`
  else verdict = '❌ 视觉和生图都不可用：这个分组只能对话，需要另配密钥或给分组开通能力'

  const result: CapabilityReport = {
    baseUrl: base,
    keyMasked: meta.keyMasked,
    keySource: meta.keySource,
    baseSource: meta.baseSource,
    codexHome: meta.codexHome,
    textModel: cfg.visionModel || '',
    visionModel: cfg.visionModel || '',
    usage,
    text,
    vision,
    image,
    verdict,
  }
  // 【只缓存"确定"的结果】上游抖（超时/5xx）导致的失败是**临时的**，
  // 缓存 6 小时会把"其实能用"冻成"不能用"，比不缓存还糟。所以遇到瞬时失败就不写缓存。
  const transient = [result.text, result.vision, result.image].some(
    (p) =>
      !p.ok &&
      // "跳过没测"不是失败，别把它当成上游抖动（否则永远不写缓存）
      !(p as ProbeResult & { skipped?: boolean }).skipped &&
      (!p.status || p.status >= 500 || /超时|timeout|fetch failed|Service temporarily|没有可用账号/i.test(p.detail || '')),
  )
  if (!options.probeImage && !transient) writeCache(cfg, result)
  else if (transient) result.verdict = `${result.verdict}（本次失败像是上游抖动，未写入缓存，下次会重测）`
  return result
}

/** 把自检结果排成人能读的多行文本。 */
export function formatReport(report: CapabilityReport): string {
  const line = (r: ProbeResult) => (r.skipped ? `跳过（${r.hint || ''}）` : r.ok ? `✅ 通（${r.ms}ms）` : `❌ ${r.status ?? ''} ${r.detail || ''}`)
  const out: string[] = []
  out.push(`站点：${report.baseUrl}（来源：${report.baseSource}）`)
  out.push(`密钥：${report.keyMasked}（来源：${report.keySource}）`)
  if (report.codexHome) out.push(`codex 配置目录：${report.codexHome}`)
  out.push(`模型：${report.textModel || '(未指定)'}`)
  if (report.usage) out.push(`额度：${report.usage.ok ? `${report.usage.mode} / ${report.usage.planName} / 剩余 ${report.usage.remaining}` : `查询失败 ${report.usage.detail}`}`)
  out.push('')
  const add = (probe: ProbeResult) => {
    if (!probe.skipped && !probe.ok && probe.hint) out.push(`   ↳ ${probe.hint}`)
  }
  out.push(`1. 文本对话    ${line(report.text)}`)
  add(report.text)
  out.push(`2. 图片输入    ${line(report.vision)}`)
  add(report.vision)
  out.push(`3. 生图        ${line(report.image)}`)
  add(report.image)
  const learned = describeLessons(3)
  if (learned.length) {
    out.push('')
    out.push('已经学到的（下次自动绕开）：')
    for (const l of learned) out.push(`  · ${l}`)
    const avoided = describeAvoided()
    if (avoided.length) out.push(`  · 已知不能用的模型：${avoided.join('、')}`)
  }
  out.push('')
  out.push(`结论：${report.verdict}`)
  return out.join('\n')
}

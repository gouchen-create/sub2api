/**
 * 工具清单（**一个地方定义，Agent 和 MCP 共用**）。
 *
 * 为什么抽出来：这套能力（爆款复刻 / 套图 / 文生图 / 自检 / 额度 / 历史）现在有两个入口 ——
 *   ① MCP 工具（给 Codex 用）
 *   ② 自带的 Agent（用中转站密钥当模型，自己就是一个助手）
 * 两边都从 `TOOL_SPECS` 取，避免"改了 MCP 忘了改 Agent"。
 *
 * 每个工具的 `run()` 都返回**一段给人看的文本**（短、带图片地址和落盘目录），
 * 直接塞回模型上下文不会炸。
 */
import path from 'node:path'
import os from 'node:os'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { errorText, fetchUsage, type GatewayConfig } from './gateway.ts'
import { runHotCopy, saveResultImages, splitSaved, buildReport, imageExt } from './hotcopy.ts'
import { normalizeForSave } from './webp.ts'
import { runSuite, buildSuiteReport } from './suite.ts'
import { runText2Image } from './text2image.ts'
import { probeCapabilities, formatReport } from './doctor.ts'
import { listHistory, appendHistory } from './store.ts'
import { maskKey } from './creds.ts'

export interface ToolSpec {
  name: string
  description: string
  /** JSON Schema（OpenAI tools / MCP inputSchema 同一份） */
  parameters: Record<string, unknown>
  run: (args: any, cfg: GatewayConfig, log: (m: string) => void) => Promise<string>
}

function toInputs(values: string[]): Array<{ file?: string; url?: string }> {
  return values.map((v) => (/^https?:\/\//i.test(v) ? { url: v } : { file: v }))
}

/** 把一批图片地址落到目录（套图/文生图/复刻都要用）。 */
export async function saveUrls(urls: string[], outDir: string, prefix = 'img'): Promise<string[]> {
  await mkdir(outDir, { recursive: true })
  const saved: string[] = []
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i]
    try {
      // 先把字节拿到手（本地 data: 直接解；http 带重试下载），再按**真实格式**定扩展名后写盘
      let bytes: Buffer
      if (url.startsWith('data:')) {
        bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
      } else {
        // 【2026-11-18】下载带重试（图床偶尔 5xx/超时，重试一下比直接放弃强）
        let last: unknown = null
        let buf: Buffer | null = null
        for (let attempt = 0; attempt < 3 && !buf; attempt += 1) {
          try {
            const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const candidate = Buffer.from(await res.arrayBuffer())
            if (!candidate.length) throw new Error('空响应')
            buf = candidate
          } catch (error) {
            last = error
            if (attempt < 2) await new Promise((r2) => setTimeout(r2, 1500))
          }
        }
        if (!buf) throw (last instanceof Error ? last : new Error(String(last)))
        bytes = buf
      }
      // 【2026-11-18 主人要求】WebP 落盘前统一转 PNG
      const norm = await normalizeForSave(bytes)
      const target = path.join(outDir, `${prefix}-${String(i + 1).padStart(2, '0')}${norm.ext}`)
      await writeFile(target, norm.bytes)
      saved.push(target + (norm.note ? ' ' + norm.note : ''))
    } catch (error) {
      saved.push(`${url}（下载失败：${error instanceof Error ? error.message : String(error)}）`)
    }
  }
  return saved
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

const IMG = { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } as const

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'generate_product_images',
    description:
      '爆款复刻：**照抄同行参考图的版式**，把商品换成我们的。一张参考图出一张图。' +
      '两种给法：① product_images + reference_images（一件商品配多张参考图）；' +
      '② pairs（**一批组**，每组自带商品图+参考图）—— 多组时**必须用 pairs 一次传完**，别一组调一次。',
    parameters: {
      type: 'object',
      properties: {
        product_images: { ...IMG, description: '自己的商品图（本地绝对路径或 http 直链）' },
        reference_images: { ...IMG, description: '同行参考图，顺序=出图顺序' },
        pairs: {
          type: 'array',
          description: '一批组，每组自己的商品图+参考图。多组时用这个，一次传完',
          items: {
            type: 'object',
            properties: {
              product: { type: 'string' },
              reference: { type: 'string' },
              product_size: { type: 'string' },
              title: { type: 'string' },
            },
            required: ['product', 'reference'],
          },
        },
        product_size: { type: 'string', description: '商品真实尺寸，例如 座高45厘米' },
        brand: { type: 'string' },
        model: { type: 'string', description: '**生图**模型（例如 gpt-image-2；默认用界面里选的那个）。**不要传视觉模型**（gemini-3.7-flash 那种）—— 传错系统会自动纠正回生图模型' },
        size: { type: 'string', description: '出图尺寸，默认 1200x1600' },
        count: { type: 'integer', description: '每张卡出几张，默认 1' },
        concurrency: { type: 'integer', description: '同时跑几组，默认 8（实测 8 路比 3 路快 2.4 倍；上游抽风时可降到 3~4）' },
        out_dir: { type: 'string' },
        review_result: { type: 'boolean', description: '出图后复核，默认 false。开启后每张多 1 次视觉请求；默认只报告不重做' },
        review_fix: { type: 'boolean', description: '复核不通过时是否自动重做这一张（默认 false = 只报告）' },
        hide_size: { type: 'boolean', description: '本单不出现任何尺寸/规格标注（默认 false）' },
        no_cache: { type: 'boolean', description: '不使用图片内容缓存（默认会用）' },
      },
    },
    run: async (args, cfg, log) => {
      const one = (v: any): string[] => (!v ? [] : Array.isArray(v) ? v : [v])
      if (Array.isArray(args.pairs) && args.pairs.length) {
        const groups = args.pairs as Array<{ product: string; reference: string; product_size?: string; title?: string }>
        // 【2026-11-18 实测】agent 把商品图路径拼错 → 4 组跑到一半才报 ENOENT（白等好几分钟）。
        // 开跑前先把"文件根本不存在"的组挑出来，直接告诉它第几组的哪个路径不对。
        {
          const bad: string[] = []
          groups.forEach((g, i) => {
            const checks: Array<[string, string | undefined]> = [['商品图', g.product], ['参考图', g.reference]]
            for (const [role, value] of checks) {
              const p = String(value || '')
              if (!p) { bad.push(`第 ${i + 1} 组的${role}是空的`); continue }
              if (/^https?:\/\//i.test(p)) continue
              if (!existsSync(p)) bad.push(`第 ${i + 1} 组（${g.title || '未命名'}）的${role}不存在：${p}`)
            }
          })
          if (bad.length) {
            return `开跑前检查没过，**没有开始跑**（免得跑一半白等）：\n` + bad.map((x) => '  ❌ ' + x).join('\n') +
              `\n\n请把这 ${bad.length} 个路径改对再传一次（路径要照抄原样，不要自己拼）。`
          }
        }
        const conc = Math.max(1, Math.min(args.concurrency ?? 8, groups.length))
        const root = args.out_dir ? path.resolve(args.out_dir, stamp()) : path.join(os.tmpdir(), 'chenshu-images', stamp())
        const lines: string[] = []
        const missing: Array<{ index: number; name: string; url: string }> = []
        let generatedNoFile = 0
        let cursor = 0
        const worker = async (): Promise<void> => {
          for (;;) {
            const i = cursor
            cursor += 1
            if (i >= groups.length) return
            const g = groups[i]
            const name = g.title || `第 ${i + 1} 组`
            try {
              log(`${name}：开始`)
              const r = await runHotCopy(cfg, {
                productImages: toInputs([g.product]),
                referenceImages: toInputs([g.reference]),
                productSize: g.product_size || args.product_size,
                model: args.model || cfg.imageModel,
                size: args.size,
                perCard: args.count || 1,
                concurrency: 1,
                reviewResult: args.review_result === true,
                reviewFix: args.review_fix === true,
                hideSize: args.hide_size === true,
                noCache: args.no_cache === true,
              }, log)
              // 【2026-11-18】组目录名带上标题（或商品图文件名），这样产出目录一眼能看出是哪个颜色/版式
              const tagSource = String(g.title || (/^https?:/i.test(String(g.product)) ? '' : path.basename(String(g.product)).replace(/\.[^.]+$/, '')))
              const tag = tagSource.replace(/[\\/:*?"<>|]/g, '_').slice(0, 30)
              const saved = await saveResultImages(r, path.join(root, `group-${String(i + 1).padStart(2, '0')}${tag ? '-' + tag : ''}`))
              const { files, failed } = splitSaved(saved)
              const first = r.results.find((x) => x.images.length)
              // 【2026-11-18 修】"成功"必须按**文件真的写下来了**算，不能只看有没有出图网址
              if (first && files.length) {
                lines.push(`${i + 1}. ${name} ✓ ${first.images[0]}`)
                lines.push(`     落盘 ${files[0]}`)
              } else if (first) {
                lines.push(`${i + 1}. ${name} ⚠️ 出图成功但没落盘 —— ${failed[0] || '未知原因'}`)
                lines.push(`     出图网址（可手动下载）：${first.images[0]}`)
                missing.push({ index: i + 1, name, url: first.images[0] })
                generatedNoFile += 1
              } else {
                lines.push(`${i + 1}. ${name} ✗ ${r.warnings.join('；') || '没出图'}`)
              }
            } catch (error) {
              lines.push(`${i + 1}. ${name} ✗ ${errorText(error)}`)
            }
          }
        }
        await Promise.all(Array.from({ length: conc }, () => worker()))
        const ordered = lines.slice().sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0]))
        const ok = ordered.filter((l) => l.includes('✓')).length
        // 【2026-11-18 修】没落盘的那些单独记一份，方便手动补下来（顺便让"成功数"说实话）
        if (missing.length) {
          await writeFile(
            path.join(root, '未落盘-可手动下载.txt'),
            missing.map((x) => `第 ${x.index} 组 ${x.name}\n${x.url}\n`).join('\n'),
            'utf8',
          )
        }
        const head = missing.length
          ? `${groups.length} 组跑完：**生成成功 ${ok + generatedNoFile}/${groups.length}，其中 ${ok} 张落盘、${generatedNoFile} 张没写下来**（网址见 ${path.join(root, '未落盘-可手动下载.txt')}）（并发 ${conc}）`
          : `${groups.length} 组跑完：成功 ${ok}/${groups.length}（并发 ${conc}）`
        return `${head}\n${ordered.join('\n')}\n输出目录：${root}`
      }
      const products = one(args.product_images)
      const refs = one(args.reference_images)
      if (!products.length || !refs.length) return '缺少图片：请给 product_images + reference_images，或用 pairs 一次传多组'
      const outDir = args.out_dir ? path.resolve(args.out_dir, stamp()) : path.join(os.tmpdir(), 'chenshu-images', stamp())
      const r = await runHotCopy(cfg, {
        productImages: toInputs(products),
        referenceImages: toInputs(refs),
        productSize: args.product_size,
        brand: args.brand,
        model: args.model || cfg.imageModel,
        size: args.size,
        perCard: args.count || 1,
        concurrency: args.concurrency,
        reviewResult: args.review_result === true,
        reviewFix: args.review_fix === true,
        hideSize: args.hide_size === true,
        noCache: args.no_cache === true,
      }, log)
      const saved = await saveResultImages(r, outDir)
      const report = buildReport(r, { outDir, savedImages: saved })
      await writeFile(path.join(outDir, 'run.json'), JSON.stringify(report, null, 2), 'utf8')
      try {
        appendHistory({
          at: new Date().toISOString(), baseUrl: cfg.baseUrl, keySource: 'agent',
          referenceImages: refs, productImages: products, productSize: args.product_size,
          model: args.model || cfg.imageModel, size: args.size,
          cards: r.results.length, ok: r.results.filter((x) => x.images.length).length,
          images: r.results.flatMap((x) => x.images), warnings: r.warnings,
          reportPath: path.join(outDir, 'run.json'),
        })
      } catch { /* 记不上不影响出图 */ }
      // 【2026-11-18 修】"成功"按**文件真的写下来了**算（以前只看有没有出图网址，图床抽风会被算成成功）
      const { files: savedFiles, failed: savedFailed } = splitSaved(saved)
      const ok = savedFiles.length
      const generated = r.results.filter((x) => x.images.length).length
      const lines = r.results.map((x) => (x.error ? `  第 ${x.index} 张 ✗ ${x.error}` : `  第 ${x.index} 张 ✓ ${x.images[0] || '(无图)'}`))
      if (savedFailed.length) {
        lines.push(`  ⚠️ 有 ${savedFailed.length} 张**出图成功但没落盘**（生成 ${generated} 张，落盘 ${ok} 张）：`)
        savedFailed.forEach((s) => lines.push('     ' + s))
        lines.push('     这些可以按上面的网址手动下载，或只重跑这几组。')
      }
      const spec = (report.referenceSpecs as any[] | undefined)?.flatMap((s) => s.specs) || []
      const allFailed = ok === 0
      const transientHint = allFailed && /502|503|504|temporarily unavailable|async_task_failed|fetch failed/i.test(r.results.map((x) => x.error || '').join(' '))
        ? '\n【注意】失败原因是**上游临时不可用（502）**，不是路径/目录问题 —— 目录是建好的。过 1~2 分钟再试一次通常就成。'
        : ''
      // 【2026-11-18】复核结论和过程提醒必须进返回文本：以前只写在 run.json / CLI 日志里，
      // 走 MCP 或 agent 工具开启复核的调用方**看不到任何结论** —— 等于白开。
      const reviewLines = r.results
        .filter((x) => x.review && !x.review.pass)
        .map((x) => {
          const reasons = (x.review?.reasons || []).join('；')
          const failed = (x.review?.items || []).filter((i) => !i.ok).map((i) => i.label).join('、')
          return `  第 ${x.index} 张 复核不通过：${reasons || failed || '见 run.json'}${x.retried ? '（已重做这张）' : ''}`
        })
      const warnLines = r.warnings.slice(0, 6).map((w) => `  · ${w}`)
      const moreWarnings = r.warnings.length > 6 ? `\n  ·（还有 ${r.warnings.length - 6} 条，见 run.json）` : ''
      return (
        `复刻完成：成功 ${ok}/${r.results.length} 张\n${lines.join('\n')}${transientHint}` +
        (reviewLines.length ? `\n【复核】\n${reviewLines.join('\n')}` : '') +
        (warnLines.length ? `\n【提醒】\n${warnLines.join('\n')}${moreWarnings}` : '') +
        (spec.length ? `\n参考图上读到的规格（不要让它们出现在成品里）：${Array.from(new Set(spec)).join('、')}` : '') +
        `\n输出目录：${outDir}`
      )
    },
  },
  {
    name: 'generate_product_suite',
    description:
      '套图：按**固定 8 张脚本**出一整套 Ozon 图（主图/痛点对比/模特/生活场景/细节×3/尺寸）。' +
      '**不需要同行的参考图**，只要自己的商品图 + 商品名。新商品从零做一整套就用它。',
    parameters: {
      type: 'object',
      properties: {
        product_image: { ...IMG, description: '自己的商品图（必填）' },
        product: { type: 'string', description: '商品是什么，例如 仿真龟背竹盆栽' },
        sp1: { type: 'string', description: '卖点1（建议俄语）' },
        sp2: { type: 'string' },
        sp3: { type: 'string' },
        pain: { type: 'string', description: '客户痛点' },
        diff: { type: 'string', description: '和别人的差异' },
        product_size: { type: 'string' },
        main_color_name: { type: 'string' },
        main_color_hex: { type: 'string' },
        model: { type: 'string', description: '**生图**模型（例如 gpt-image-2；默认用界面里选的那个）。**不要传视觉模型**（gemini-3.7-flash 那种）—— 传错系统会自动纠正回生图模型' },
        size: { type: 'string' },
        count: { type: 'integer' },
        concurrency: { type: 'integer', description: '同时出几张，默认 8（实测 8 路比 3 路快 2.4 倍）' },
        out_dir: { type: 'string' },
      },
      required: ['product_image', 'product'],
    },
    run: async (args, cfg, log) => {
      const images = !args.product_image ? [] : Array.isArray(args.product_image) ? args.product_image : [args.product_image]
      if (!images.length || !args.product) return '套图需要：product_image（商品图）+ product（商品名）'
      const outDir = args.out_dir ? path.resolve(args.out_dir, stamp()) : path.join(os.tmpdir(), 'chenshu-suite', stamp())
      const r = await runSuite(cfg, {
        productImages: toInputs(images),
        product: args.product,
        sp1: args.sp1, sp2: args.sp2, sp3: args.sp3,
        pain: args.pain, diff: args.diff,
        productSize: args.product_size,
        mainColorName: args.main_color_name,
        mainColorHex: args.main_color_hex,
        model: args.model || cfg.imageModel,
        size: args.size,
        perCard: args.count,
        concurrency: args.concurrency,
      }, log)
      const saved = await saveUrls(r.results.flatMap((x) => x.images), outDir, 'suite')
      await writeFile(path.join(outDir, 'run.json'), JSON.stringify(buildSuiteReport(r, { outDir, saved }), null, 2), 'utf8')
      const lines = r.results.map((x) => (x.error ? `  ${x.index}. ${x.title} ✗ ${x.error}` : `  ${x.index}. ${x.title} ✓ ${x.images[0] || '(无图)'}`))
      const ok = r.results.filter((x) => x.images.length).length
      return `套图完成：成功 ${ok}/${r.results.length} 张\n${lines.join('\n')}\n输出目录：${outDir}`
    },
  },
  {
    name: 'generate_image_from_text',
    description:
      '文生图：只给一句提示词直接出图。**没有参考图就没有商品一致性** —— 出来的是想象图，不是你的商品。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '提示词（俄语或英语效果更好）' },
        count: { type: 'integer', description: '出几张，默认 1' },
        model: { type: 'string', description: '**生图**模型（例如 gpt-image-2；默认用界面里选的那个）。**不要传视觉模型**（gemini-3.7-flash 那种）—— 传错系统会自动纠正回生图模型' },
        size: { type: 'string' },
        out_dir: { type: 'string' },
      },
      required: ['prompt'],
    },
    run: async (args, cfg, log) => {
      const outDir = args.out_dir ? path.resolve(args.out_dir, stamp()) : path.join(os.tmpdir(), 'chenshu-text2image', stamp())
      const r = await runText2Image(cfg, { prompt: args.prompt, n: args.count, model: args.model || cfg.imageModel, size: args.size }, log)
      const saved = await saveUrls(r.images, outDir, 'text')
      await writeFile(path.join(outDir, 'run.json'), JSON.stringify({ generatedAt: new Date().toISOString(), mode: 'text2image', prompt: r.prompt, images: r.images, saved }, null, 2), 'utf8')
      return `文生图完成：${r.images.length} 张\n${r.images.map((u) => '  ' + u).join('\n')}\n输出目录：${outDir}`
    },
  },
  {
    name: 'check_capabilities',
    description: '自检：这把密钥能不能 ① 文本对话 ② 看图（拆解参考图要）③ 生图（出成品要）。开跑前先跑它。',
    parameters: { type: 'object', properties: { probe_image: { type: 'boolean', description: '是否真的试出一张图（会花钱，默认不试）' } } },
    run: async (args, cfg) => {
      const report = await probeCapabilities(cfg, { keyMasked: maskKey(cfg.imageKey), keySource: 'agent', baseSource: 'agent' }, { probeImage: Boolean(args.probe_image) })
      return formatReport(report)
    },
  },
  {
    name: 'check_balance',
    description: '查这把密钥的额度 / 余额 / 用量。',
    parameters: { type: 'object', properties: {} },
    run: async (_args, cfg) => {
      const u: any = await fetchUsage(cfg)
      return `模式 ${u?.mode || '-'}｜剩余 ${u?.remaining ?? '-'} ${u?.unit || ''}｜今日请求 ${u?.usage?.today?.requests ?? '-'}`
    },
  },
  {
    name: 'list_history',
    description: '看这台电脑上最近跑过的出图记录（时间/张数/成功数/图片地址）。回答"上次那张图在哪"用它。',
    parameters: { type: 'object', properties: { limit: { type: 'integer', description: '看最近几条，默认 5' } } },
    run: async (args) => {
      const items = listHistory(args.limit ?? 5)
      if (!items.length) return '还没有历史记录。'
      return items
        .map((it, i) => {
          const head = `${i + 1}. ${it.at.slice(0, 16)}｜成功 ${it.ok}/${it.cards}${it.dryRun ? '（dry-run）' : ''}`
          const detail = [it.productSize ? `   尺寸 ${it.productSize}` : '', ...it.images.slice(0, 2).map((u) => `   ${u}`)].filter(Boolean).join('\n')
          return `${head}\n${detail}`
        })
        .join('\n')
    },
  },
]

export function findTool(name: string): ToolSpec | undefined {
  return TOOL_SPECS.find((t) => t.name === name)
}

/** 给 OpenAI 兼容接口用的 tools 数组。 */
export function openAiTools(): Array<Record<string, unknown>> {
  return TOOL_SPECS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
}

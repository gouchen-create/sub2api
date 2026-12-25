#!/usr/bin/env node
/**
 * 辰数「电商改图」MCP Server（stdio）。
 *
 * 暴露两个工具：
 *   - generate_product_images  爆款复刻：商品图 + 同行参考图 → 成品图
 *   - check_balance            查这把密钥的额度 / 余额 / 用量
 *
 * 为什么要单独一个 MCP Server：网页版只能人点，接进 codex / CC Switch 之后
 * 「给这个商品做一套 Ozon 主图」这句话就能直接出图，参数也能被脚本复用。
 *
 * 配置全部走环境变量（见 SKILL.md 第六节）：
 *   SUB2API_BASE_URL / SUB2API_IMAGE_KEY / SUB2API_VISION_KEY
 *   SUB2API_IMAGE_MODEL / SUB2API_VISION_MODEL / SUB2API_OUT_DIR
 *
 * ⚠️ stdio 通道下 **stdout 只能走协议**，所有日志一律走 stderr。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import {
  normalizeBaseUrl,
  fetchUsage,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VISION_MODEL,
  DEFAULT_IMAGE_SIZE,
  type GatewayConfig,
} from '../lib/gateway.ts'
import { runHotCopy, saveResultImages, buildReport } from '../lib/hotcopy.ts'
import { runSuite, buildSuiteReport } from '../lib/suite.ts'
import { runText2Image } from '../lib/text2image.ts'
import { resolveCredentials, maskKey , noKeyHint } from '../lib/creds.ts'
import { appendHistory, getProfile, getTemplate, listHistory, saveProfile } from '../lib/store.ts'
import { probeCapabilities, formatReport } from '../lib/doctor.ts'

const SERVER_NAME = 'chenshu-image'
const SERVER_VERSION = '0.1.0'

function log(message: string): void {
  process.stderr.write(`[${SERVER_NAME}] ${message}\n`)
}

/**
 * 组装网关配置。
 *
 * **钥匙默认用 codex 自己那把**（读 ~/.codex/auth.json + config.toml），
 * 用户不需要在 MCP 的 env 里填任何密钥。填了 SUB2API_IMAGE_KEY 就以它为主。
 * 主钥匙所在分组缺能力时，自动退到 SUB2API_FALLBACK_IMAGE_KEY / _VISION_KEY。
 */
function readConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  const creds = resolveCredentials({ apiKey: overrides.imageKey, baseUrl: overrides.baseUrl })
  return {
    baseUrl: normalizeBaseUrl(creds.baseUrl),
    imageKey: creds.apiKey,
    visionKey: (overrides.visionKey || process.env.SUB2API_VISION_KEY || '').trim() || creds.apiKey,
    // 【2026-11-18 修】原来这两行漏了 credentials.json（~/.chenshu-image/credentials.json）里的模型名：
    // 文件里配了 visionModel / imageModel 也永远不生效，MCP 会一路退到 codex 的 config.toml 或内置默认值。
    // 现在的顺序：调用方指定 > 环境变量 > credentials.json > codex 的模型 > 内置默认。
    imageModel: overrides.imageModel || process.env.SUB2API_IMAGE_MODEL || creds.imageModel || DEFAULT_IMAGE_MODEL,
    visionModel: overrides.visionModel || process.env.SUB2API_VISION_MODEL || creds.visionModel || creds.source.codexModel || DEFAULT_VISION_MODEL,
    fallbackImageKey: creds.fallbackImageKey,
    fallbackVisionKey: creds.fallbackVisionKey,
  }
}

/** 把路径 / 直链统一成技能包的 ImageInput。 */
function toInputs(values: string[]): Array<{ file?: string; url?: string }> {
  return values.map((value) => (/^https?:\/\//i.test(value) ? { url: value } : { file: value }))
}

function textResult(text: string, isError = false) {
  return { content: [{ type: 'text' as const, text }], isError }
}

const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })

server.registerTool(
  'generate_product_images',
  {
    title: '生成电商图（爆款复刻）',
    description:
      '把同行的爆款参考图复刻成我们自己商品的成品图：一张参考图出一张图，' +
      '版式 / 文字位置照抄参考图，商品和文案换成我们的，图上一个汉字都不会有。' +
      '需要提供自己的商品图和至少一张同行参考图（本地路径或图片直链都行）。' +
      '图片会存到平台对象存储并返回可长期访问的地址。',
    inputSchema: {
      // ⚠️ 这里刻意用 union：AI 客户端经常把"只有一张图"写成字符串而不是数组，
      // 之前直接报 "expected array, received string"，白跑一轮。两种写法都收，代码里统一成数组。
      product_images: z
        .union([z.string(), z.array(z.string()).min(1)])
        .optional()
        .describe('自己的商品图：本地绝对路径或图片直链（一个字符串，或字符串数组；多张时只有第 1 张参与出图）。**用 pairs 一次传多组时可省略**'),
      reference_images: z
        .union([z.string(), z.array(z.string()).min(1)])
        .optional()
        .describe('同行爆款参考图：本地绝对路径或图片直链（一个字符串，或字符串数组）。顺序就是出图顺序，每张出一张图。**用 pairs 一次传多组时可省略**'),
      market: z.string().optional().describe('目标市场，默认 ozon（当前只实现 Ozon / 俄语）'),
      language: z.string().optional().describe('成品文案语言，默认 ru（当前只实现俄语）'),
      count: z.number().int().min(1).max(4).optional().describe('每张卡出几张图，默认 1'),
      concurrency: z
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe('同时跑几组（每组=拆解+出图）。默认 8（实测 8 路比 3 路快 2.4 倍）；12 更快但上游更容易限流/503；设 1 最稳最慢'),
      brand: z.string().optional().describe('商品品牌名，留空则用视觉模型从商品图上读到的'),
      product_size: z
        .string()
        .optional()
        .describe('商品实际尺寸，例如「高 120 厘米」。尺寸图 / 使用图靠它定比例，强烈建议填。'),
      model: z.string().optional().describe(`生图模型，默认 ${DEFAULT_IMAGE_MODEL}`),
      size: z.string().optional().describe(`出图尺寸，默认 ${DEFAULT_IMAGE_SIZE}`),
      out_dir: z.string().optional().describe('图片落盘目录；不填就用系统临时目录'),
      review_result: z
        .boolean()
        .optional()
        .describe('出图后复核，默认 false。开启后每张多 1 次视觉请求；**默认只报告不重做**，结论会写进返回文本。'),
      review_fix: z
        .boolean()
        .optional()
        .describe('复核不通过时是否自动重做这一张（默认 false = 只报告）。开启后最多重做一次，不整批重跑。'),
      no_cache: z
        .boolean()
        .optional()
        .describe('不使用图片内容缓存（默认会用：同一张参考图重跑免拆解、商品事实整批共用一份）'),
      hide_size: z
        .boolean()
        .optional()
        .describe('本单不出现任何尺寸/规格标注（默认 false）。开启后参考图上的规格行、尺寸标签、数量角标整块不画。'),
      /**
       * ⚠️ "一批组"的正规用法：**一次调用把所有组传完**。
       * 每组 = 自己的商品图 + 自己的参考图（他们说的"两个一组、后面的替换前面的"就是这个）。
       * 9 组一次调用 vs 9 次调用，总时长能差好几倍 —— 每次 MCP 往返都要等整批跑完才算完。
       */
      pairs: z
        .array(
          z.object({
            product: z.string().describe('这一组的商品图（要保留的主体）'),
            reference: z.string().describe('这一组的参考图（要照抄的版式）'),
            product_size: z.string().optional().describe('这一组的商品尺寸，例如 座高45厘米'),
            title: z.string().optional().describe('这一组叫什么（只用于报告里区分）'),
          }),
        )
        .min(1)
        .optional()
        .describe('一批"组"。一次调用把所有组都传进来，不要一组调一次'),
      profile: z.string().optional().describe('套用已存档案（记住的商品图/尺寸/模型/输出目录…）'),
      remember_as: z.string().optional().describe('跑完把这次的设置存成档案，下次一句 profile 就能复用（不存密钥）'),
      from_template: z.string().optional().describe('套用已存模板：用上次的脚本直接出图，跳过拆解（省时间省钱）'),
    },
  },
  async (args) => {
    let cfg: GatewayConfig
    try {
      cfg = readConfig()
    } catch (error) {
      return textResult(`配置有问题：${error instanceof Error ? error.message : String(error)}`, true)
    }
    if (!cfg.imageKey) {
      return textResult('缺少 SUB2API_IMAGE_KEY（生图密钥）。请在 MCP 配置的 env 里补上。', true)
    }

    // 档案 / 模板：把"上次说过的事"补上（这次明确给了的优先）
    const profile = args.profile ? getProfile(args.profile) : null
    if (args.profile && !profile) return textResult(`没有这个档案：${args.profile}。先用 remember_as 存一个。`, true)
    const template = args.from_template ? getTemplate(args.from_template) : null
    if (args.from_template && !template) return textResult(`没有这个模板：${args.from_template}`, true)

    // ---- 一条"批"的路：pairs 里每组自带商品图 + 参考图，按 concurrency 并发出图 ----
    if (args.pairs && args.pairs.length) {
      const groups = args.pairs
      const conc = Math.max(1, Math.min(args.concurrency ?? 8, groups.length))
      const stampP = new Date().toISOString().replace(/[:.]/g, '-')
      const outRootP = args.out_dir ? path.resolve(args.out_dir, stampP) : path.join(os.tmpdir(), 'ai-image-hotcopy', stampP)
      log(`开始：${groups.length} 组，并发 ${conc}`)
      const lines: string[] = []
      let cursorP = 0
      let doneP = 0
      const workerP = async (): Promise<void> => {
        for (;;) {
          const i = cursorP
          cursorP += 1
          if (i >= groups.length) return
          const g = groups[i]
          const name = g.title || `第 ${i + 1} 组`
          try {
            log(`${name}：开始`)
            const one = await runHotCopy(
              cfg,
              {
                productImages: toInputs([g.product]),
                referenceImages: toInputs([g.reference]),
                brand: args.brand || undefined,
                productSize: g.product_size || args.product_size || undefined,
                model: args.model || cfg.imageModel,
                size: args.size,
                perCard: args.count || 1,
                concurrency: 1,
                reviewResult: args.review_result === true,
                reviewFix: args.review_fix === true,
                hideSize: args.hide_size === true,
                noCache: args.no_cache === true,
              },
              log,
            )
            const dir = path.join(outRootP, `group-${String(i + 1).padStart(2, '0')}`)
            const saved = await saveResultImages(one, dir)
            const first = one.results.find((item) => item.images.length)
            lines.push(first ? `${i + 1}. ${name} ✓ ${first.images[0]}` : `${i + 1}. ${name} ✗ ${one.warnings.join('；') || '没出图'}`)
            if (saved.length) lines.push(`     落盘 ${saved[0]}`)
            // 【2026-11-18】同上：复核结论（默认只报告不重做）要出现在 MCP 返回里
            const reviewedOne = one.results.filter((item) => item.review)
            const badOne = reviewedOne.filter((item) => item.review && !item.review.pass)
            if (badOne.length) {
              lines.push(`     复核不通过 ${badOne.length}/${reviewedOne.length}：` +
                badOne.map((item) => (item.review?.reasons || []).join('；') || item.review?.items?.filter((i) => !i.ok).map((i) => i.label).join('、') || '见 run.json').join(' | '))
            }
          } catch (error) {
            lines.push(`${i + 1}. ${name} ✗ ${error instanceof Error ? error.message : String(error)}`)
          }
          doneP += 1
          log(`进度 ${doneP}/${groups.length}`)
        }
      }
      const t0 = Date.now()
      await Promise.all(Array.from({ length: conc }, () => workerP()))
      const secs = Math.round((Date.now() - t0) / 1000)
      const ordered = lines.slice().sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0]))
      const okCount = ordered.filter((l) => l.includes('✓')).length
      return textResult(
        `${groups.length} 组跑完：成功 ${okCount}/${groups.length}，用时 ${secs} 秒（并发 ${conc}）\n\n` +
          ordered.join('\n') +
          `\n\n输出目录：${outRootP}`,
      )
    }

    // 单个字符串 / 数组 都收，统一成数组
    const asList = (v?: string | string[]): string[] => (!v ? [] : Array.isArray(v) ? v : [v])
    const givenProducts = asList(args.product_images)
    const givenRefs = asList(args.reference_images)
    const productImages = givenProducts.length ? givenProducts : (profile?.productImages || template?.productImages || [])
    const referenceImages = givenRefs.length ? givenRefs : (profile?.referenceImages || template?.referenceImages || [])
    const productSize = args.product_size || profile?.productSize || template?.productSize || undefined
    const size = args.size || profile?.size || template?.size || undefined
    const model = args.model || profile?.model || template?.model || cfg.imageModel
    const outRoot = args.out_dir || profile?.outDir

    if (!productImages.length || !referenceImages.length) {
      return textResult(
        '缺少图片。两种给法：\n' +
          '① 单件商品多张参考图：product_images + reference_images\n' +
          '② **一批组（推荐）**：pairs = [{product, reference}, {product, reference}, …] —— 一次把多组都传完，别一组调一次',
        true,
      )
    }

    const startedAt = Date.now()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const outDir = outRoot
      ? path.resolve(String(outRoot), stamp)
      : path.join(os.tmpdir(), 'ai-image-hotcopy', stamp)

    try {
      await mkdir(outDir, { recursive: true })
      log(`开始：商品图 ${productImages.length} 张、参考图 ${referenceImages.length} 张${template ? '（模板复用：跳过拆解）' : ''}`)
      const result = await runHotCopy(
        cfg,
        {
          productImages: toInputs(productImages),
          referenceImages: toInputs(referenceImages),
          brand: args.brand || profile?.brand,
          productSize,
          market: args.market || profile?.market,
          language: args.language || profile?.language,
          model,
          size,
          perCard: args.count || profile?.perCard,
          concurrency: args.concurrency ?? profile?.concurrency,
          presetCards: template ? template.cards.map((c) => ({ prompt: c.prompt, reference: c.reference, title: c.title })) : undefined,
          // 【2026-11-18 补】这一支（不带 pairs 的常规用法）原来**一个开关都没传**：
          // review_result / review_fix / hide_size / no_cache 全被吞掉，只有 pairs 那支生效。
          reviewResult: args.review_result === true,
          reviewFix: args.review_fix === true,
          hideSize: args.hide_size === true,
          noCache: args.no_cache === true,
        },
        log,
      )
      // 流水账 + 可选存档案
      try {
        appendHistory({
          at: new Date().toISOString(),
          profile: profile?.name,
          baseUrl: cfg.baseUrl,
          keySource: 'mcp',
          referenceImages,
          productImages,
          productSize,
          model,
          size,
          cards: result.results.length,
          ok: result.results.filter((item) => item.images.length).length,
          images: result.results.flatMap((item) => item.images),
          warnings: result.warnings,
          reportPath: path.join(outDir, 'run.json'),
          elapsedMs: Date.now() - startedAt,
        })
      } catch { /* 记不上不影响出图 */ }
      if (args.remember_as) {
        try {
          saveProfile({
            name: args.remember_as,
            productImages,
            referenceImages,
            brand: args.brand || profile?.brand,
            productSize,
            market: args.market || profile?.market,
            language: args.language || profile?.language,
            model,
            size,
            perCard: args.count || profile?.perCard,
            outDir: outRoot ? String(outRoot) : undefined,
            updatedAt: new Date().toISOString(),
          })
          log(`已存档案「${args.remember_as}」`)
        } catch { /* 存不上不影响出图 */ }
      }
      const saved = await saveResultImages(result, outDir)
      const report = buildReport(result, {
        baseUrl: cfg.baseUrl,
        model: args.model || cfg.imageModel,
        visionModel: cfg.visionModel,
        size: args.size || DEFAULT_IMAGE_SIZE,
        outDir,
        savedImages: saved,
      })
      await writeFile(path.join(outDir, 'run.json'), JSON.stringify(report, null, 2), 'utf8')

      const ok = result.results.filter((item) => item.images.length).length
      const failed = result.results.length - ok
      const lines = [
        `完成：成功 ${ok} 张 / 共 ${result.results.length} 张（失败 ${failed}）`,
        `输出目录：${outDir}`,
      ]
      for (const item of result.results) {
        if (item.error) lines.push(`  第 ${item.index} 张 ✗ ${item.error}`)
        else lines.push(`  第 ${item.index} 张 ✓ ${item.images[0]}`)
      }
      if (result.warnings.length) lines.push(`提醒：${result.warnings.join('；')}`)
      // 【2026-11-18】复核结论必须给出来：以前只有 warnings/失败，开了 review_result 的调用方
      // 看不到复核结果 —— 等于白开。默认只报告不重做，所以这里就是「人看结论」的入口。
      const reviewed = result.results.filter((item) => item.review)
      if (reviewed.length) {
        const bad = reviewed.filter((item) => item.review && !item.review.pass)
        lines.push(
          bad.length
            ? `复核：${bad.length}/${reviewed.length} 张不通过\n` +
              bad
                .map((item) => {
                  const reasons = (item.review?.reasons || []).join('；')
                  const failedItems = (item.review?.items || []).filter((i) => !i.ok).map((i) => i.label).join('、')
                  return `  第 ${item.index} 张：${reasons || failedItems || '见 run.json'}${item.retried ? '（已重做这张）' : ''}`
                })
                .join('\n')
            : `复核：${reviewed.length} 张全部通过`,
        )
      }
      return textResult(`${lines.join('\n')}\n\n完整报告（含每张卡发给模型的提示词）：${path.join(outDir, 'run.json')}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`失败：${message}`)
      return textResult(`出图失败：${message}`, true)
    }
  },
)

server.registerTool(
  'check_balance',
  {
    title: '查密钥额度 / 余额',
    description:
      '查当前密钥（SUB2API_IMAGE_KEY）的额度、余额、今日用量和各模型用量。' +
      '用来在出图前确认这把密钥还有额度、以及它属于哪个分组。',
    inputSchema: {},
  },
  async () => {
    const cfg = readConfig()
    if (!cfg.imageKey) return textResult('缺少 SUB2API_IMAGE_KEY（生图密钥）', true)
    try {
      const usage = await fetchUsage(cfg)
      const lines: string[] = ['额度查询结果：']
      if (usage?.mode) lines.push(`  模式：${usage.mode}`)
      if (usage?.isValid !== undefined) lines.push(`  密钥有效：${usage.isValid ? '是' : '否'}`)
      if (usage?.status) lines.push(`  状态：${usage.status}`)
      if (usage?.quota) {
        lines.push(
          `  额度：上限 ${usage.quota.limit} ${usage.quota.unit || ''}／已用 ${usage.quota.used}／剩余 ${usage.quota.remaining}`,
        )
      }
      if (usage?.remaining !== undefined) lines.push(`  剩余：${usage.remaining} ${usage.unit || ''}`)
      if (Array.isArray(usage?.rate_limits)) {
        for (const item of usage.rate_limits) {
          lines.push(`  窗口 ${item.window}：${item.used}/${item.limit}（剩余 ${item.remaining}）`)
        }
      }
      if (usage?.days_until_expiry !== undefined) lines.push(`  还有 ${usage.days_until_expiry} 天过期`)
      if (usage?.usage) lines.push(`  用量总览：${JSON.stringify(usage.usage)}`)
      lines.push('', '原始返回：', JSON.stringify(usage, null, 2).slice(0, 4000))
      return textResult(lines.join('\n'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`查询额度失败：${message}`)
      return textResult(`查询额度失败：${message}`, true)
    }
  },
)

server.registerTool(
  'list_history',
  {
    title: '查历史出图记录',
    description:
      '列出最近跑过的出图记录：时间、商品尺寸、成功几张、出图地址、报告路径。' +
      '用来回答"上次那把椅子出的图在哪""上次是什么尺寸"这类问题。只读本地流水账，不花钱。',
    inputSchema: {
      limit: z.number().int().min(1).max(50).optional().describe('看最近几条，默认 10'),
    },
  },
  async (args) => {
    const items = listHistory(args.limit ?? 10)
    if (!items.length) return textResult('还没有历史记录。跑一次出图就会记下来。')
    const lines = items.map((it, index) => {
      const head = `${index + 1}. ${it.at.slice(0, 16)}｜成功 ${it.ok}/${it.cards}${it.dryRun ? '（dry-run）' : ''}${it.profile ? `｜档案=${it.profile}` : ''}`
      const detail = [
        it.productSize ? `   商品尺寸：${it.productSize}` : '',
        ...it.images.slice(0, 3).map((u) => `   ${u}`),
        it.reportPath ? `   报告：${it.reportPath}` : '',
      ].filter(Boolean).join('\n')
      return `${head}\n${detail}`
    })
    return textResult(lines.join('\n\n'))
  },
)

server.registerTool(
  'check_capabilities',
  {
    title: '自检：这把钥匙能不能作图',
    description:
      '检查当前密钥（默认是 codex 自己的密钥）所在分组能不能：① 文本对话 ② 看图（拆解参考图要用）③ 生图（出成品要用）。' +
      '三项缺哪一项会直接说清该去哪儿开。排错先跑这个，比盲目出图快。',
    inputSchema: {
      probe_image: z.boolean().optional().describe('是否真的尝试生图一次（会产生少量费用；默认不试）'),
    },
  },
  async (args) => {
    const cfg = readConfig()
    if (!cfg.imageKey) return textResult('没找到任何密钥：既没有 SUB2API_IMAGE_KEY，也没能从 codex 的 auth.json 读到', true)
    try {
      const creds = resolveCredentials({})
      const report = await probeCapabilities(
        cfg,
        {
          keyMasked: maskKey(cfg.imageKey),
          keySource: creds.source.apiKey,
          baseSource: creds.source.baseUrl,
          codexHome: creds.source.codexHome,
        },
        { probeImage: Boolean(args.probe_image) },
      )
      return textResult(formatReport(report), !(report.text.ok && report.vision.ok))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return textResult(`自检失败：${message}`, true)
    }
  },
)

/** 把一批图片地址落到目录里（套图 / 文生图用）。 */
async function saveUrls(urls: string[], outDir: string, prefix = 'img'): Promise<string[]> {
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(outDir, { recursive: true })
  const saved: string[] = []
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i]
    const target = path.join(outDir, `${prefix}-${String(i + 1).padStart(2, '0')}.png`)
    try {
      if (url.startsWith('data:')) {
        await writeFile(target, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
      } else {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        await writeFile(target, Buffer.from(await response.arrayBuffer()))
      }
      saved.push(target)
    } catch (error) {
      saved.push(`${url}（下载失败：${error instanceof Error ? error.message : String(error)}）`)
    }
  }
  return saved
}

server.registerTool(
  'generate_product_suite',
  {
    title: '套图（Ozon 一套 8 张）',
    description:
      '给一张自己的商品图 + 商品是什么，按**固定 8 张脚本**出一整套 Ozon 图（主图 / 痛点对比 / 模特 / 生活场景 / 细节×3 / 尺寸）。' +
      '**不需要同行的参考图**。每张都会带上你的商品图当参考，保证是同一件商品。' +
      '（要"照抄同行版式"请用 generate_product_images）。',
    inputSchema: {
      product_image: z.union([z.string(), z.array(z.string())]).describe('自己的商品图（必填）：本地绝对路径或图片直链'),
      product: z.string().describe('商品是什么，例如「仿真龟背竹盆栽」。8 张脚本全靠它'),
      sp1: z.string().optional().describe('卖点 1（建议俄语，会印在图上）'),
      sp2: z.string().optional().describe('卖点 2'),
      sp3: z.string().optional().describe('卖点 3'),
      pain: z.string().optional().describe('客户痛点（写在痛点对比图上）'),
      diff: z.string().optional().describe('和别人的差异'),
      product_size: z.string().optional().describe('商品真实尺寸，例如 高120厘米。模特图和尺寸图靠它'),
      main_color_name: z.string().optional().describe('商品主色中文名（不填则由脚本按商品推断）'),
      main_color_hex: z.string().optional().describe('商品主色 #RRGGBB，填了第 1 张主图按它配色'),
      model: z.string().optional(),
      size: z.string().optional().describe('出图尺寸，默认 1200x1600'),
      count: z.number().int().min(1).max(4).optional().describe('每张卡出几张，默认 1'),
      concurrency: z.number().int().min(1).max(12).optional().describe('同时出几张，默认 8（实测 8 路比 3 路快 2.4 倍；12 更快但更容易被上游限流）'),
      out_dir: z.string().optional().describe('落盘目录；不填用系统临时目录'),
    },
  },
  async (args) => {
    const cfg = readConfig()
    if (!cfg.imageKey) return textResult(noKeyHint(), true)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const outDir = args.out_dir ? path.resolve(args.out_dir, stamp) : path.join(os.tmpdir(), 'chenshu-suite', stamp)
    try {
      const result = await runSuite(
        cfg,
        {
          productImages: toInputs(Array.isArray(args.product_image) ? args.product_image : [args.product_image]),
          product: args.product,
          sp1: args.sp1,
          sp2: args.sp2,
          sp3: args.sp3,
          pain: args.pain,
          diff: args.diff,
          productSize: args.product_size,
          mainColorName: args.main_color_name,
          mainColorHex: args.main_color_hex,
          model: args.model || cfg.imageModel,
          size: args.size,
          perCard: args.count,
          concurrency: args.concurrency,
        },
        log,
      )
      const allUrls = result.results.flatMap((item) => item.images)
      await saveUrls(allUrls, outDir, 'suite')
      await writeFile(path.join(outDir, 'run.json'), JSON.stringify(buildSuiteReport(result, { outDir }), null, 2), 'utf8')
      const lines = result.results.map((item) =>
        item.error ? `  ${item.index}. ${item.title} ✗ ${item.error}` : `  ${item.index}. ${item.title} ✓ ${item.images[0] || '(无图)'}`,
      )
      const ok = result.results.filter((item) => item.images.length).length
      return textResult(`套图完成：成功 ${ok}/${result.results.length} 张\n${lines.join('\n')}\n\n输出目录：${outDir}`)
    } catch (error) {
      return textResult(`套图失败：${error instanceof Error ? error.message : String(error)}`, true)
    }
  },
)

server.registerTool(
  'generate_image_from_text',
  {
    title: '文生图（一句话出图）',
    description:
      '只给一句提示词，直接出图（走 /v1/images/generations）。' +
      '**注意：没有参考图就没有商品一致性** —— 出来的是想象图，不是你的商品。' +
      '要"必须是这件商品"请用 generate_product_suite（套图）或 generate_product_images（爆款复刻）。',
    inputSchema: {
      prompt: z.string().describe('提示词（必填）。写俄语或英语效果比中文好'),
      count: z.number().int().min(1).max(4).optional().describe('出几张，默认 1'),
      model: z.string().optional(),
      size: z.string().optional().describe('出图尺寸，默认 1200x1600'),
      out_dir: z.string().optional(),
    },
  },
  async (args) => {
    const cfg = readConfig()
    if (!cfg.imageKey) return textResult(noKeyHint(), true)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const outDir = args.out_dir ? path.resolve(args.out_dir, stamp) : path.join(os.tmpdir(), 'chenshu-text2image', stamp)
    try {
      const result = await runText2Image(cfg, { prompt: args.prompt, n: args.count, model: args.model, size: args.size }, log)
      const saved = await saveUrls(result.images, outDir, 'text')
      await writeFile(
        path.join(outDir, 'run.json'),
        JSON.stringify({ generatedAt: new Date().toISOString(), mode: 'text2image', prompt: result.prompt, images: result.images, saved, outDir }, null, 2),
        'utf8',
      )
      return textResult(`文生图完成：${result.images.length} 张\n${result.images.map((u) => '  ' + u).join('\n')}\n\n输出目录：${outDir}`)
    } catch (error) {
      return textResult(`文生图失败：${error instanceof Error ? error.message : String(error)}`, true)
    }
  },
)

async function main(): Promise<void> {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  log(`已启动（v${SERVER_VERSION}）；站点 ${normalizeBaseUrl(process.env.SUB2API_BASE_URL)}`)
}

main().catch((error) => {
  log(`启动失败：${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exit(1)
})

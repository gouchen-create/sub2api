#!/usr/bin/env node
/**
 * 爆款复刻命令行（技能包自带）。
 *
 * 用法（最省事的形态）：
 *   export SUB2API_IMAGE_KEY=sk-xxxx          # 生图密钥（分组必须开了「允许生图」）
 *   export SUB2API_VISION_KEY=sk-yyyy         # 视觉密钥（拆解参考图用，可不填，默认同上）
 *   node --experimental-strip-types bin/hotcopy.ts \
 *     --product ./我的商品.png \
 *     --ref ./同行1.png --ref ./同行2.png
 *
 * 它会：拆解每张参考图 → 一张参考图出一张图 → 把图片和 run.json 落到输出目录。
 *
 * 运行环境：Node >= 22.6（要支持直接跑 .ts）。没装依赖，不需要 npm install。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { normalizeBaseUrl, DEFAULT_IMAGE_MODEL, DEFAULT_VISION_MODEL, type GatewayConfig, type ImageInput } from '../lib/gateway.ts'
import { runHotCopy, saveResultImages, buildReport } from '../lib/hotcopy.ts'
import { resolveCredentials, maskKey, noKeyHint } from '../lib/creds.ts'
import { runSuite, buildSuiteReport } from '../lib/suite.ts'
import { runText2Image } from '../lib/text2image.ts'
import { askAgent, agentConfig, type AgentMessage } from '../lib/agent.ts'
import { startWebUi, openBrowser, openDesktopWindow } from '../lib/webui.ts'
import {
  appendHistory, getProfile, getTemplate, listHistory, listProfiles, listTemplates,
  removeProfile, removeTemplate, saveProfile, saveTemplate, storeLocation,
} from '../lib/store.ts'
import { describeAvoided, forgetAllLessons, forgetLesson, listLessons } from '../lib/lessons.ts'
import { probeCapabilities, formatReport } from '../lib/doctor.ts'

interface Args {
  key: string
  /** 记忆：具名档案（存偏好）/ 模板（存脚本） */
  profile: string
  saveProfileName: string
  template: string
  saveTemplateName: string
  /** 哪些参数是命令行上**明确给过**的（给过的就不被档案覆盖） */
  given: Set<string>
  product: string[]
  ref: string[]
  brand: string
  productSize: string
  market: string
  language: string
  model: string
  visionModel: string
  size: string
  perCard: number
  concurrency: number
  out: string
  baseUrl: string
  lock: boolean
  dryRun: boolean
  json: boolean
  /** 出图后复核（--review，默认关） */
  review: boolean
  /** 复核不通过时自动重做这一张（--review-fix，默认关 = 只报告） */
  reviewFix: boolean
  /** 本单不要任何尺寸/规格标注（--hide-size） */
  hideSize: boolean
  /** 关掉图片内容缓存（--no-cache） */
  noCache: boolean
}

const USAGE = `爆款复刻 CLI

必填：
  --product <图片路径或直链>    我们的商品图（可多次，只有第 1 张参与出图）
  --ref     <图片路径或直链>    同行参考图（可多次，顺序 = 出图顺序）

可选：
  --brand <名字>               商品品牌（留空用视觉模型读到的）
  --product-size "<尺寸>"      商品实际尺寸，例：高 120 厘米
  --market <市场>              默认 ozon（当前只实现 Ozon/俄语）
  --language <语言>            默认 ru
  --model <模型>               生图模型，默认 ${DEFAULT_IMAGE_MODEL}
  --vision-model <模型>        视觉模型，默认 ${DEFAULT_VISION_MODEL}
  --size <WxH>                 出图尺寸，默认 1200x1600
  --per-card <N>               每张卡出几张，默认 1
  --concurrency <N>            同时跑几组（拆解+出图），默认 8（实测 8 路比 3 路快 2.4 倍）；12 更快但更容易被上游限流
  --out <目录>                 输出目录，默认系统临时目录
  --base-url <地址>            站点地址，默认 https://chenshuapi.com
  --no-lock                    关掉商品一致性锁定（默认开）
  --dry-run                    只拆解 + 成卡，不出图（省钱、用来检查脚本）
  --review                     出图后复核（默认关；每张多 1 次视觉请求。**只报告不重做**）
  --review-fix                 复核不通过时自动重做这一张（最多一次）；不加就是只报告
  --hide-size                  本单不出现任何尺寸/规格标注（规格行、尺寸标签、数量角标整块不画）
  --no-cache                   不用图片内容缓存（默认会用：同一张图重跑免拆解、商品事实整批共用）
  --json                       把结果以 JSON 打到 stdout（图片仍落盘）
  --key <密钥>                 直接指定密钥（默认：环境变量 → codex 自己的 auth.json）
  --profile <名字>              套用档案（记住的商品图/尺寸/模型/输出目录…）
  --save-profile <名字>         这次跑完，把设置存成档案（下次一句话就能复用）
  --template <名字>             套用模板（用上次存下来的脚本直接出图，**跳过拆解**）
  --save-template <名字>        这次跑完，把脚本存成模板（含最终提示词）

子命令：
  doctor [--probe-image] [--json]   自检：这把钥匙能不能拆解 + 出图
  profiles [show <名字>|rm <名字>]  看/删档案
  templates                         看已存的模板
  lessons [--forget <id>|--reset]   看出错自动记下的"教训"（含已知不能用的模型）
  ui [--port 8787] [--no-open]                     **网页界面**：拖图片进来 + 聊天（推荐）
  agent ["一句话"] [--model M] [--effort low|medium|high]   命令行助手（模型走中转站密钥）
  suite --product-image <图> --product "<商品名>"   套图：按固定 8 张脚本出一整套
  text  --prompt "<提示词>"                         文生图：一句话直接出图
  history [--last N]                看最近跑过的记录（含出图地址）
  reuse <序号|模板名> [--out 目录]   复用：第 N 条历史的设置，或某个模板的脚本
  记忆目录：~/.chenshu-image（可用 CHENSHU_IMAGE_HOME 改）

环境变量：
  SUB2API_IMAGE_KEY    生图密钥（必填）
  SUB2API_VISION_KEY   视觉密钥（不填则用生图密钥）
  SUB2API_BASE_URL     站点地址
  SUB2API_IMAGE_MODEL  生图模型
  SUB2API_VISION_MODEL 视觉模型
`

function parseArgs(argv: string[]): Args {
  const args: Args = {
    key: process.env.SUB2API_IMAGE_KEY || '',
    profile: '', saveProfileName: '', template: '', saveTemplateName: '',
    given: new Set<string>(),
    product: [], ref: [], brand: '', productSize: '', market: 'ozon', language: 'ru',
    // 【2026-11-18 修】这里原来直接把内置默认值填进了 args，导致后面 credentials.json 里的模型名
    // 永远没有机会生效（args 已经非空）。留空串，让「环境变量 > credentials.json > 内置默认」在真正建 cfg 时再决定。
    model: process.env.SUB2API_IMAGE_MODEL || '',
    visionModel: process.env.SUB2API_VISION_MODEL || '',
    size: '1200x1600', perCard: 1, concurrency: 8, out: '',
    baseUrl: process.env.SUB2API_BASE_URL || '', lock: true, dryRun: false, json: false, review: false, reviewFix: false, hideSize: false, noCache: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const next = (): string => {
      const value = argv[i + 1]
      if (value === undefined) throw new Error(`${token} 后面缺参数`)
      i += 1
      return value
    }
    if (token.startsWith('--')) args.given.add(token)
    switch (token) {
      case '--key': case '-k': args.key = next(); break
      case '--profile': args.profile = next(); break
      case '--save-profile': args.saveProfileName = next(); break
      case '--template': args.template = next(); break
      case '--save-template': args.saveTemplateName = next(); break
      case '--product': args.product.push(next()); break
      case '--ref': args.ref.push(next()); break
      case '--brand': args.brand = next(); break
      case '--product-size': args.productSize = next(); break
      case '--market': args.market = next(); break
      case '--language': args.language = next(); break
      case '--model': args.model = next(); break
      case '--vision-model': args.visionModel = next(); break
      case '--size': args.size = next(); break
      case '--per-card': args.perCard = positiveInt(next(), token); break
      case '--concurrency': args.concurrency = positiveInt(next(), token); break
      case '--out': args.out = next(); break
      case '--base-url': args.baseUrl = next(); break
      case '--no-lock': args.lock = false; break
      case '--dry-run': args.dryRun = true; break
      case '--review': args.review = true; break
      case '--review-fix': args.reviewFix = true; break
      case '--hide-size': args.hideSize = true; break
      case '--no-cache': args.noCache = true; break
      case '--json': args.json = true; break
      case '-h': case '--help': console.log(USAGE); process.exit(0); break
      default: throw new Error(`不认识的参数：${token}`)
    }
  }
  return args
}

/** `--per-card` / `--concurrency` 这类必须是小正整数，写错了要当场报错而不是发个 NaN 给网关。 */
function positiveInt(raw: string, token: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new Error(`${token} 需要一个 >=1 的整数，收到：${raw}`)
  return value
}

function toInputs(values: string[]): ImageInput[] {
  // http(s) 开头的当直链，其余当本地文件。
  return values.map((value) => (/^https?:\/\//i.test(value) ? { url: value } : { file: value }))
}

/**
 * 能力自检：node bin/hotcopy.ts doctor [--probe-image]
 * 回答「现在这把钥匙能不能跑完整流程」——拆解要看图、出图要生图能力，缺哪一项直接说清。
 */
async function runDoctor(argv: string[]): Promise<void> {
  const probeImage = argv.includes('--probe-image')
// 同一天不重复自检（省 20 秒）；--force 强制重测
const forceProbe = argv.includes('--force')
  const asJson = argv.includes('--json')
  const baseArgIndex = argv.indexOf('--base-url')
  const baseUrlArg = baseArgIndex >= 0 ? argv[baseArgIndex + 1] : ''
  const creds = resolveCredentials({ baseUrl: baseUrlArg })
  const cfg: GatewayConfig = {
    baseUrl: creds.baseUrl,
    imageKey: creds.apiKey,
    visionKey: (process.env.SUB2API_VISION_KEY || '').trim() || creds.apiKey,
    // 【2026-11-18 修】和 MCP 同一个毛病：这里跳过了 credentials.json 里的模型名，配了不生效。
    imageModel: process.env.SUB2API_IMAGE_MODEL || creds.imageModel || undefined,
    visionModel: process.env.SUB2API_VISION_MODEL || creds.visionModel || creds.source.codexModel || undefined,
    fallbackImageKey: creds.fallbackImageKey,
    fallbackVisionKey: creds.fallbackVisionKey,
  }
  if (!creds.apiKey) {
    console.error('没找到任何密钥：既没有 SUB2API_IMAGE_KEY，也没能从 codex 的 auth.json 里读到（' + creds.source.codexHome + '）')
    process.exit(2)
  }
  const report = await probeCapabilities(cfg, {
    keyMasked: maskKey(creds.apiKey),
    keySource: creds.source.apiKey,
    baseSource: creds.source.baseUrl,
    codexHome: creds.source.codexHome,
  }, { probeImage, force: forceProbe })
  console.log(asJson ? JSON.stringify(report, null, 2) : formatReport(report))
  process.exit(report.text.ok && report.vision.ok && report.image.ok ? 0 : 1)
}

/** 看档案 / 模板 / 历史 —— 这三条都是"只读"，方便随时确认记住了什么。 */
async function runMemory(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv
  if (sub === 'profiles') {
    const [action, name] = rest
    if (action === 'show' && name) {
      const p = getProfile(name)
      console.log(p ? JSON.stringify(p, null, 2) : `没有这个档案：${name}`)
      return
    }
    if ((action === 'rm' || action === 'remove') && name) {
      console.log(removeProfile(name) ? `已删档案 ${name}` : `没有这个档案：${name}`)
      return
    }
    const all = listProfiles()
    const names = Object.keys(all)
    console.log(names.length ? `共 ${names.length} 个档案（${storeLocation()}）：` : '还没有任何档案。跑一次加 --save-profile <名字> 就会存下来。')
    for (const n of names) {
      const it = all[n]
      console.log(`  · ${n}  商品尺寸=${it.productSize || '-'}  模型=${it.model || '-'}  输出目录=${it.outDir || '-'}  更新=${(it.updatedAt || '').slice(0, 16)}`)
    }
    return
  }
  if (sub === 'templates') {
    const items = listTemplates()
    console.log(items.length ? `共 ${items.length} 个模板：` : '还没有模板。跑一次加 --save-template <名字> 就会存下来。')
    for (const it of items) console.log(`  · ${it.name}  ${it.cards} 张  ${(it.createdAt || '').slice(0, 16)}`)
    return
  }
  if (sub === 'lessons') {
    // 教训库：出错自动记下来的"这类错是什么、该怎么绕"
    if (rest.includes('--reset')) { forgetAllLessons(); console.log('已清空教训库（下次重新学）'); return }
    const forgetIdx = rest.indexOf('--forget')
    if (forgetIdx >= 0) {
      const id = rest[forgetIdx + 1]
      console.log(id && forgetLesson(id) ? `已忘掉：${id}` : `没找到这条教训：${id || '(没给 id)'}`)
      return
    }
    const items = listLessons()
    console.log(`教训库（${storeLocation()}/lessons.json）：`)
    if (!items.length) console.log('  （还空着——出错时会自动记下来）')
    for (const it of items) {
      console.log(`  · ${it.id}`)
      console.log(`      ${it.title}｜见过 ${it.count} 次｜最近 ${it.lastSeen.slice(0, 16)}`)
      console.log(`      原因：${it.cause}`)
      console.log(`      规避：${it.fix}`)
    }
    const avoided = describeAvoided()
    if (avoided.length) console.log(`  已知不能用的模型（下次直接跳过）：${avoided.join('、')}`)
    return
  }
  if (sub === 'history') {
    const idx = rest.indexOf('--last')
    const limit = idx >= 0 ? Number(rest[idx + 1]) || 10 : 10
    const items = listHistory(limit)
    if (!items.length) { console.log('还没有历史记录。'); return }
    console.log(`最近 ${items.length} 次（${storeLocation()}/history.jsonl）：`)
    items.forEach((it, i) => {
      console.log(`${i + 1}. ${it.at.slice(0, 16)}  ${it.dryRun ? '[dry-run]' : ''}${it.profile ? `档案=${it.profile} ` : ''}成功 ${it.ok}/${it.cards}`)
      if (it.productSize) console.log(`     商品尺寸 ${it.productSize}`)
      for (const u of it.images.slice(0, 3)) console.log(`     ${u}`)
      if (it.reportPath) console.log(`     报告 ${it.reportPath}`)
    })
    return
  }
  throw new Error('用法：profiles | templates | history [--last N]')
}

/** 套图：hotcopy suite --product-image 图 --product "商品名" … */
async function runSuiteCmd(argv: string[]): Promise<void> {
  const get = (flag: string): string => { const i = argv.indexOf(flag); return i >= 0 ? (argv[i + 1] || '') : '' }
  const getAll = (flag: string): string[] => argv.filter((_, i) => argv[i - 1] === flag)
  const creds = resolveCredentials({ baseUrl: get('--base-url') })
  if (!creds.apiKey) { console.error(noKeyHint()); process.exit(2) }
  const images = getAll('--product-image')
  const product = get('--product')
  if (!images.length || !product) {
    console.error('用法：hotcopy suite --product-image <商品图> --product "<商品名>" [--sp1 <卖点1> --sp2 … --sp3 …] [--product-size <尺寸>] [--out <目录>] [--concurrency 3]')
    process.exit(2)
  }
  const cfg: GatewayConfig = {
    baseUrl: creds.baseUrl, imageKey: creds.apiKey, visionKey: creds.visionKey || creds.apiKey,
    imageModel: get('--model') || undefined, visionModel: creds.visionModel,
    visionModel: get('--vision-model') || creds.visionModel,
    fallbackImageKey: creds.fallbackImageKey, fallbackVisionKey: creds.fallbackVisionKey,
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = path.resolve(get('--out') || path.join(os.tmpdir(), 'chenshu-suite'), stamp)
  await mkdir(outDir, { recursive: true })
  const log = (message: string): void => { process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`) }
  const result = await runSuite(cfg, {
    productImages: images.map((v) => ({ file: v })),
    product,
    sp1: get('--sp1') || undefined, sp2: get('--sp2') || undefined, sp3: get('--sp3') || undefined,
    pain: get('--pain') || undefined, diff: get('--diff') || undefined,
    productSize: get('--product-size') || undefined,
    mainColorName: get('--main-color') || undefined, mainColorHex: get('--main-color-hex') || undefined,
    model: get('--model') || undefined, size: get('--size') || undefined,
    perCard: Number(get('--count')) || 1, concurrency: Number(get('--concurrency')) || 8,
  }, log)
  const mkdirp = async (d: string) => { await mkdir(d, { recursive: true }) }
  const saved: string[] = []
  for (const item of result.results) {
    if (!item.images.length) continue
    const dir = path.join(outDir, `card-${String(item.index).padStart(2, '0')}`)
    await mkdirp(dir)
    for (let i = 0; i < item.images.length; i += 1) {
      const url = item.images[i]
      try {
        const buf = url.startsWith('data:')
          ? Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
          : Buffer.from(await (await fetch(url)).arrayBuffer())
        const target = path.join(dir, `${String(i + 1).padStart(2, '0')}.png`)
        await writeFile(target, buf)
        saved.push(target)
      } catch (error) { saved.push(`${url}（下载失败）`) }
    }
  }
  await writeFile(path.join(outDir, 'run.json'), JSON.stringify(buildSuiteReport(result, { outDir, saved }), null, 2), 'utf8')
  const ok = result.results.filter((item) => item.images.length).length
  console.log(`\n套图结果（${ok}/${result.results.length}）：`)
  for (const item of result.results) console.log(item.error ? `  第 ${item.index} 张 ✗ ${item.error}` : `  第 ${item.index} 张 ✓ ${item.images[0]}`)
  console.log(`\n报告：${path.join(outDir, 'run.json')}`)
}

/** 文生图：hotcopy text --prompt "…" */
async function runTextCmd(argv: string[]): Promise<void> {
  const get = (flag: string): string => { const i = argv.indexOf(flag); return i >= 0 ? (argv[i + 1] || '') : '' }
  const creds = resolveCredentials({})
  const prompt = get('--prompt')
  if (!prompt) { console.error('用法：hotcopy text --prompt "<提示词>" [--count 1] [--size 1200x1600] [--out <目录>]'); process.exit(2) }
  const cfg: GatewayConfig = {
    baseUrl: creds.baseUrl, imageKey: creds.apiKey, visionKey: creds.visionKey || creds.apiKey,
    imageModel: get('--model') || creds.imageModel || undefined,
    fallbackImageKey: creds.fallbackImageKey, fallbackVisionKey: creds.fallbackVisionKey,
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = path.resolve(get('--out') || path.join(os.tmpdir(), 'chenshu-text2image'), stamp)
  await mkdir(outDir, { recursive: true })
  const log = (message: string): void => { process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`) }
  const result = await runText2Image(cfg, {
    prompt,
    n: Number(get('--count')) || 1,
    model: get('--model') || undefined,
    size: get('--size') || undefined,
  }, log)
  await writeFile(path.join(outDir, 'run.json'), JSON.stringify({ mode: 'text2image', prompt: result.prompt, images: result.images }, null, 2), 'utf8')
  console.log(`\n文生图结果（${result.images.length} 张）：`)
  for (const u of result.images) console.log('  ✓ ' + u)
  console.log(`\n输出目录：${outDir}`)
}

/**
 * 自带 Agent：hotcopy agent ["一句话"]
 * - 带话 → 问一句就退出（适合脚本 / 一次性任务）
 * - 不带话 → 进交互式，可以连续聊（会记住上下文）
 */
async function runAgentCmd(argv: string[]): Promise<void> {
  const get = (flag: string): string => { const i = argv.indexOf(flag); return i >= 0 ? (argv[i + 1] || '') : '' }
  const flagsWithValue = new Set(['--model', '--steps', '--effort'])
  const words: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    if (flagsWithValue.has(argv[i])) { i += 1; continue }
    if (argv[i].startsWith('--')) continue
    words.push(argv[i])
  }
  const cfg = agentConfig()
  if (!cfg.imageKey) { console.error(noKeyHint()); process.exit(2) }
  const effort = (get('--effort') || 'low') as 'low' | 'medium' | 'high'
  const options = { model: get('--model') || 'gpt-5.6-sol', maxSteps: Number(get('--steps')) || 8, reasoningEffort: effort }
  const log = (line: string): void => { process.stderr.write(`  ${line}\n`) }

  const say = async (message: string, history: AgentMessage[]): Promise<AgentMessage[]> => {
    const t0 = Date.now()
    const turn = await askAgent(cfg, message, history, log, options)
    console.log(`\n${turn.reply}\n`)
    if (turn.called.length) console.log(`（用了 ${Math.round((Date.now() - t0) / 1000)} 秒，调了：${Array.from(new Set(turn.called)).join(', ')}）`)
    return turn.history
  }

  if (words.length) {
    await say(words.join(' '), [])
    return
  }

  console.log('辰数电商改图助手（模型：' + options.model + '）')
  console.log('直接说你要做什么，例如：把这个商品按同行那张图复刻一下（图片给路径或链接）')
  console.log('输入 exit 退出。\n')
  const readline = await import('node:readline')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '你> ' })
  let history: AgentMessage[] = []
  rl.prompt()
  for await (const line of rl) {
    const text = line.trim()
    if (!text) { rl.prompt(); continue }
    if (text === 'exit' || text === 'quit') break
    try {
      history = await say(text, history)
    } catch (error) {
      console.error(`出错：${error instanceof Error ? error.message : String(error)}`)
    }
    rl.prompt()
  }
  rl.close()
}

/**
 * 网页界面：hotcopy ui [--port 8787] [--browser] [--size 1180x780]
 * 拖图片进来 + 聊天，比命令行省事（不用手打图片路径）。
 *
 * 【2026-11-28 主人要求】默认用**独立桌面窗口**打开（Edge 的 --app 模式），
 * 看起来就是一个桌面小软件；加 `--browser` 才退回普通浏览器标签。
 */
async function runUiCmd(argv: string[]): Promise<void> {
  const get = (flag: string): string => { const i = argv.indexOf(flag); return i >= 0 ? (argv[i + 1] || '') : '' }
  const cfg = agentConfig()
  if (!cfg.imageKey) { console.error(noKeyHint()); process.exit(2) }
  const port = Number(get('--port')) || 8787
  const sizeRaw = get('--size')
  const sizeMatch = sizeRaw.match(/^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i)
  const size = sizeMatch
    ? { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) }
    : {}
  const { url, close } = startWebUi(cfg, { port })
  console.log('')
  console.log('  辰数改图 · 桌面版已启动')
  console.log('  地址：' + url + '（只在你自己电脑上能打开）')
  console.log('  用法：把图片/文件拖进窗口（或 Ctrl+V 粘贴截图），再说一句要做什么')
  console.log('  关掉这个命令行窗口 = 关掉界面')
  console.log('')
  if (!argv.includes('--no-open')) {
    if (argv.includes('--browser')) {
      openBrowser(url)
    } else if (!openDesktopWindow(url, size)) {
      console.log('  没找到 Edge / Chrome，改用默认浏览器打开')
      openBrowser(url)
    }
  }
  process.on('SIGINT', () => { close(); process.exit(0) })
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv[0] === 'ui') { await runUiCmd(argv.slice(1)); return }
  if (argv[0] === 'agent') { await runAgentCmd(argv.slice(1)); return }
  if (argv[0] === 'suite') { await runSuiteCmd(argv.slice(1)); return }
  if (argv[0] === 'text') { await runTextCmd(argv.slice(1)); return }
  if (argv[0] === 'doctor') {
    await runDoctor(argv.slice(1))
    return
  }
  if (['profiles', 'templates', 'history', 'lessons'].includes(argv[0])) {
    await runMemory(argv)
    return
  }
  if (argv[0] === 'reuse') {
    // reuse <序号|模板名>：序号来自 history，模板名来自 templates
    const idx = argv.indexOf('--out')
    const outArg = idx >= 0 ? argv[idx + 1] : ''
    const target = argv.slice(1).filter((a) => !a.startsWith('--') && a !== outArg)[0]
    if (!target) throw new Error('用法：reuse <序号|模板名> [--out 目录]')
    const tpl = getTemplate(target)
    const asNumber = Number(target)
    if (tpl) {
      const rest = ['--template', target, '--product', ...tpl.productImages, '--ref', ...tpl.referenceImages]
      if (tpl.productSize) rest.push('--product-size', tpl.productSize)
      if (tpl.size) rest.push('--size', tpl.size)
      if (tpl.model) rest.push('--model', tpl.model)
      if (outArg) rest.push('--out', outArg)
      await mainWith(rest)
      return
    }
    if (Number.isInteger(asNumber) && asNumber >= 1) {
      const items = listHistory(asNumber)
      const item = items[asNumber - 1]
      if (!item) throw new Error(`历史里没有第 ${asNumber} 条`)
      const rest = ['--product', ...item.productImages, '--ref', ...item.referenceImages]
      if (item.productSize) rest.push('--product-size', item.productSize)
      if (item.model) rest.push('--model', item.model)
      if (item.size) rest.push('--size', item.size)
      if (item.profile) rest.push('--profile', item.profile)
      if (outArg) rest.push('--out', outArg)
      await mainWith(rest)
      return
    }
    throw new Error(`找不到第 ${target} 条历史，也没有叫这个名字的模板。先跑 hotcopy history 看看。`)
  }
  await mainWith(argv)
}

/** 真正的执行入口（reuse 会带着拼好的参数再进来一次）。 */
async function mainWith(argv: string[]): Promise<void> {
  const args = parseArgs(argv)
  // 钥匙：显式参数 > 环境变量 > **codex 自己的凭据**（~/.codex/auth.json + config.toml）
  const creds = resolveCredentials({ apiKey: args.key, baseUrl: args.baseUrl })
  const imageKey = creds.apiKey
  if (!imageKey && !args.dryRun) {
    console.error(noKeyHint())
    console.error('先跑一次自检看看： node bin/hotcopy.ts doctor')
    console.error(USAGE)
    process.exit(2)
  }
  // 档案：命令行**明确给过**的参数优先，其余从档案里补
  const profile = args.profile ? getProfile(args.profile) : null
  if (args.profile && !profile) {
    console.error(`没有这个档案：${args.profile}（先用 --save-profile 存一个，或 hotcopy profiles 看看有哪些）`)
    process.exit(2)
  }
  if (profile) {
    const pick = <T>(givenFlag: string, current: T, fromProfile: T | undefined): T =>
      args.given.has(givenFlag) || fromProfile === undefined || fromProfile === '' ? current : fromProfile
    if (!args.given.has('--product') && profile.productImages?.length) args.product = profile.productImages
    if (!args.given.has('--ref') && profile.referenceImages?.length) args.ref = profile.referenceImages
    args.brand = pick('--brand', args.brand, profile.brand)
    args.productSize = pick('--product-size', args.productSize, profile.productSize)
    args.model = pick('--model', args.model, profile.model)
    args.visionModel = pick('--vision-model', args.visionModel, profile.visionModel)
    args.size = pick('--size', args.size, profile.size)
    args.out = pick('--out', args.out, profile.outDir)
    if (!args.given.has('--per-card') && profile.perCard) args.perCard = profile.perCard
    if (!args.given.has('--concurrency') && profile.concurrency) args.concurrency = profile.concurrency
  }

  // 模板：直接拿存下来的脚本来出图（跳过拆解）
  const template = args.template ? getTemplate(args.template) : null
  if (args.template && !template) {
    console.error(`没有这个模板：${args.template}（hotcopy templates 看看有哪些）`)
    process.exit(2)
  }
  if (template) {
    if (!args.product.length && template.productImages.length) args.product = template.productImages
    if (!args.ref.length && template.referenceImages.length) args.ref = template.referenceImages
    if (!args.productSize && template.productSize) args.productSize = template.productSize
  }

  // 档案和模板都套完了，这时候才检查"到底有没有图可跑"
  if (!args.product.length || !args.ref.length) {
    console.error('--product 和 --ref 都至少要给一个（或者用 --profile / --template 带上）')
    process.exit(2)
  }

  const cfg: GatewayConfig = {
    baseUrl: normalizeBaseUrl(creds.baseUrl),
    imageKey,
    visionKey: (process.env.SUB2API_VISION_KEY || '').trim() || imageKey,
    imageModel: args.model,
    // 视觉模型：显式 > 环境变量 > credentials.json > 内置默认（gemini-4-argon）。
    // 为什么**不**拿 codex 那个模型去试图片：codex 用的文本模型不接受图片输入（实测 400），白等一次。
    visionModel: args.visionModel || process.env.SUB2API_VISION_MODEL || creds.visionModel || undefined,
    fallbackImageKey: creds.fallbackImageKey,
    fallbackVisionKey: creds.fallbackVisionKey,
  }

  const startedAt = Date.now()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = args.out ? path.resolve(args.out, stamp) : path.join(os.tmpdir(), 'ai-image-hotcopy', stamp)
  await mkdir(outDir, { recursive: true })

  const log = (message: string): void => {
    process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`)
  }

  // 【2026-11-18 修】cfg 里为空是正常的（真正生效要等 gateway 里兜默认值），
  // 但日志直接打空串/undefined 会让人以为没配好，所以这里打**实际会用**的那个模型名。
  log(`站点 ${cfg.baseUrl}｜生图模型 ${cfg.imageModel || DEFAULT_IMAGE_MODEL}｜视觉模型 ${cfg.visionModel || DEFAULT_VISION_MODEL}`)
  log(`商品图 ${args.product.length} 张、参考图 ${args.ref.length} 张 → 预计出 ${args.ref.length} 张图`)

  if (args.dryRun) {
    // 干跑仍要拆解（拆解会调一次视觉模型），只是不出图 —— 出图才是花钱的大头。
    log('dry-run：拆解 + 成卡，不出图')
  }

  const result = await runHotCopy(cfg, {
    productImages: toInputs(args.product),
    referenceImages: toInputs(args.ref),
    brand: args.brand,
    productSize: args.productSize,
    market: args.market,
    language: args.language,
    model: args.model,
    size: args.size,
    perCard: args.perCard,
    locked: args.lock,
    concurrency: args.concurrency,
    // --dry-run：只拆解 + 成卡，绝不出图（省钱、用来检查脚本）
    analyzeOnly: args.dryRun,
    // --review：出图后复核（默认关，开了每张多 1 次视觉请求）
    reviewResult: args.review,
    reviewFix: args.reviewFix,
    hideSize: args.hideSize,
    noCache: args.noCache,
    // 模板复用：跳过拆解，直接用存下来的最终提示词
    presetCards: template ? template.cards.map((c) => ({ prompt: c.prompt, reference: c.reference, title: c.title })) : undefined,
  }, log)

  const saved = args.dryRun ? [] : await saveResultImages(result, outDir)
  const report = buildReport(result, {
    baseUrl: cfg.baseUrl,
    model: args.model,
    visionModel: args.visionModel,
    size: args.size,
    dryRun: args.dryRun,
    savedImages: saved,
  })

  const reportPath = path.join(outDir, 'run.json')
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8')

  const ok = result.results.filter((item) => item.images.length).length
  const failed = result.results.length - ok
  log(`完成：成功 ${ok} 张、失败 ${failed} 张`)
  log(`输出目录：${outDir}`)

  // ---- 记忆：流水账 + 档案 + 模板（三件都只是"把这次的经验留下来"）----
  try {
    appendHistory({
      at: new Date().toISOString(),
      profile: args.profile || undefined,
      baseUrl: cfg.baseUrl,
      keySource: creds.source.apiKey,
      referenceImages: args.ref,
      productImages: args.product,
      productSize: args.productSize || undefined,
      model: args.model,
      size: args.size,
      cards: result.results.length,
      ok,
      images: result.results.flatMap((item) => item.images),
      warnings: result.warnings,
      reportPath,
      dryRun: args.dryRun,
      elapsedMs: Date.now() - startedAt,
    })
  } catch (error) {
    log(`流水账写入失败（不影响出图）：${error instanceof Error ? error.message : String(error)}`)
  }

  if (args.saveProfileName) {
    const file = saveProfile({
      name: args.saveProfileName,
      productImages: args.product,
      referenceImages: args.ref,
      brand: args.brand || undefined,
      productSize: args.productSize || undefined,
      market: args.market,
      language: args.language,
      model: args.model,
      visionModel: args.visionModel,
      size: args.size,
      perCard: args.perCard,
      concurrency: args.concurrency,
      outDir: args.out ? path.resolve(args.out) : undefined,
      updatedAt: new Date().toISOString(),
    })
    log(`已存档案「${args.saveProfileName}」→ ${file}`)
  }

  if (args.saveTemplateName && !args.dryRun) {
    const file = saveTemplate({
      name: args.saveTemplateName,
      createdAt: new Date().toISOString(),
      productImages: args.product,
      referenceImages: args.ref,
      productSize: args.productSize || undefined,
      size: args.size,
      model: args.model,
      cards: result.results.map((item, position) => ({
        index: item.index,
        title: item.title,
        prompt: item.prompt,
        reference: item.reference || position + 1,
      })),
    })
    log(`已存模板「${args.saveTemplateName}」（${result.results.length} 张脚本）→ ${file}`)
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`\n出图结果（${ok}/${result.results.length}）：`)
    for (const item of result.results) {
      if (item.error) console.log(`  第 ${item.index} 张  ✗ ${item.error}`)
      else console.log(`  第 ${item.index} 张  ✓ ${item.images[0]}`)
    }
    if (result.warnings.length) {
      console.log('\n提醒：')
      for (const warning of result.warnings) console.log(`  - ${warning}`)
    }
    console.log(`\n完整报告：${reportPath}`)
    if (args.profile || args.saveProfileName || args.saveTemplateName) {
      console.log(`记忆目录：${storeLocation()}（hotcopy history / profiles / templates / lessons 可查）`)
    }
  }
}

main().catch((error) => {
  console.error(`失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

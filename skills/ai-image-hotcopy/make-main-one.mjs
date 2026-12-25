/**
 * make-main-one.mjs —— 只出「主图」一张，且让判据真正驱动提示词。
 *
 * 和 CLI 的区别：CLI 的复刻/套图不给颜色与场景参数，judge 只能"报告"不能"注入"。
 * 这里直接调 buildOzonScript（主图那张）+ composeImagePrompt，把
 *   · mainColorHex / mainColorName（商品主色 → 主图派生色板）
 *   · sceneEn（场景，来自类目基线）
 *   · 额外的硬约束（高彩度面积 ≤25%、背景中性、不许出现规格数字…）
 * 拼进提示词，只出 1 张。
 *
 * usage:
 *   node make-main-one.mjs --product <img> --name "<商品名>" [--sp1 ..--sp3 ..]
 *        [--hex "#2E6E86"] [--color-name "тёмно-бирюзовый"]
 *        [--scene "<english scene>"] [--size ".."] [--out <dir>] [--seed-note ..]
 */
import fs from 'node:fs'
import path from 'node:path'
import { resolveCredentials } from './lib/creds.ts'
import { normalizeBaseUrl, generateImages } from './lib/gateway.ts'
import { buildSuiteCards } from './lib/suite.ts'
import { composeImagePrompt } from './lib/hotcopy.ts'

function arg(name, def = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : def
}
const need = (n) => {
  const v = arg(n)
  if (!v) { console.error('缺少 --' + n); process.exit(2) }
  return v
}

const product = need('product')
const name = need('name')
const outDir = path.resolve(arg('out', './make-main-one'))
const hex = arg('hex')
const colorName = arg('color-name')
const sceneEn = arg('scene')
const productSize = arg('size')
const sp1 = arg('sp1'), sp2 = arg('sp2'), sp3 = arg('sp3')

const creds = resolveCredentials({ baseUrl: arg('base-url') })
if (!creds.apiKey) { console.error('没有生图密钥'); process.exit(2) }
const cfg = {
  baseUrl: creds.baseUrl,
  imageKey: creds.apiKey,
  visionKey: (process.env.SUB2API_VISION_KEY || '').trim() || creds.apiKey,
  imageModel: process.env.SUB2API_IMAGE_MODEL || creds.imageModel || undefined,
  visionModel: process.env.SUB2API_VISION_MODEL || creds.visionModel || undefined,
  fallbackImageKey: creds.fallbackImageKey,
  fallbackVisionKey: creds.fallbackVisionKey,
}

const cards = buildSuiteCards({
  product: name, sp1, sp2, sp3,
  mainColorHex: hex, mainColorName: colorName,
  sceneEn, productSize,
})
const card = cards[0]                       // 主图
let prompt = composeImagePrompt(card, { locked: true, hasReference: true, productImageNumber: 1 })

// ← 判据注入：这些硬约束来自 ozon-image-judge 的实测结论
const constraints = [
  'HARD CONSTRAINTS (from category-baseline audit, must obey):',
  '- Total area of highly saturated pixels (HSV S >= 0.35) must stay below 25% of the frame.',
  '- Background chroma must stay low: keep it neutral or only slightly tinted (desaturate it).',
  '- Do NOT put large flat saturated props (bright lids, boxes, banners) in the frame.',
  '- Overall image brightness (mean value) should land around 0.70-0.75; avoid a dark, heavy frame.',
  '- No dimension numbers, no volume badges, no brand names unless explicitly provided.',
].join('\n')
prompt = prompt + '\n\n' + constraints

console.log('[make-main-one] 主图提示词长度', prompt.length, '｜主色', hex || '(自动)', '｜场景', sceneEn || '(默认)')

const res = await generateImages(cfg, {
  prompt,
  images: [{ file: product }],
  model: arg('model') || cfg.imageModel,
  size: arg('size-out', '1200x1600'),
  n: 1,
  baseDir: outDir,
  onProgress: (m) => console.log('  ' + m),
})

fs.mkdirSync(outDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const rec = { at: stamp, product, name, hex, colorName, sceneEn, prompt, images: res.images, channel: res.channel, taskId: res.taskId }
fs.writeFileSync(path.join(outDir, `run-${stamp}.json`), JSON.stringify(rec, null, 1), 'utf8')
console.log('RESULT ' + JSON.stringify(res.images))

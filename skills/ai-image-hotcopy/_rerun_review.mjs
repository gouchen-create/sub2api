import { reviewHotImage } from './lib/aiImageHot.ts'
import { resolveCredentials } from './lib/creds.ts'
import { readdirSync, existsSync, writeFileSync, statSync } from 'node:fs'
const root = 'C:/Users/Administrator/Desktop/12111'
const creds = resolveCredentials({})
const cfg = { baseUrl: creds.baseUrl, imageKey: creds.apiKey, visionKey: creds.visionKey || creds.apiKey, imageModel: creds.imageModel || 'gpt-image-2', visionModel: 'claude-sonnet-5', fallbackImageKey: creds.fallbackImageKey, fallbackVisionKey: creds.fallbackVisionKey }
const refDir = root + '/参考图'
const refs = readdirSync(refDir).map((f) => ({ f, t: statSync(refDir + '/' + f).mtimeMs })).sort((a, b) => a.t - b.t).map((x) => x.f)
const prodFiles = { '产品1-白色': '6faea7e90952a1ca9bd304170c6a4a03.jpg', '产品2-米色': '2bfbc143126f362d19fee712cae02642.jpg', '产品3-藏蓝': 'ec5497f5c34d4629f3d78b2b44e19137.jpg', '产品4-蓝白灰场景': '5c622e403a5f743b8f646e461e2b4bd9.jpg' }
const arch = root + '/成品-按产品归档'
const targets = []
for (const p of Object.keys(prodFiles)) {
  const dir = arch + '/' + p
  if (!existsSync(dir)) continue
  for (const f of readdirSync(dir).filter((x) => /^参考图\d+\.png$/.test(x)).sort()) {
    const j = Number(f.match(/\d+/)[0])
    targets.push({ product: p, ref: j, file: dir + '/' + f, productFile: prodFiles[p] })
  }
}
console.log('要复核 ' + targets.length + ' 张（并发 3）')
const out = []
let cursor = 0
async function worker() {
  for (;;) {
    const i = cursor++; if (i >= targets.length) return
    const t = targets[i]; const t0 = Date.now()
    try {
      const v = await reviewHotImage(cfg, { reference: { file: refDir + '/' + refs[t.ref - 1] }, product: { file: root + '/产品图/' + t.productFile }, generated: { file: t.file }, baseDir: root })
      const bad = (v.items || []).filter((x) => !x.ok).map((x) => x.label + ':' + x.note).join('｜')
      out.push({ product: t.product, ref: t.ref, pass: v.pass, parsed: v.parsed, bad, reasons: v.reasons, ms: Date.now() - t0 })
      console.log('  ' + t.product + ' × 参考图' + t.ref + ' -> ' + (v.pass ? '通过' : '不通过') + '  ' + (bad || '').slice(0, 90))
    } catch (e) {
      out.push({ product: t.product, ref: t.ref, pass: null, error: String(e.message), ms: Date.now() - t0 })
      console.log('  ' + t.product + ' × 参考图' + t.ref + ' -> 复核失败 ' + String(e.message).slice(0, 70))
    }
  }
}
await Promise.all([worker(), worker(), worker()])
writeFileSync(root + '/审核-机审结论.json', JSON.stringify(out, null, 2), 'utf8')
const ok = out.filter((x) => x.pass === true).length
console.log('复核完成：通过 ' + ok + ' / ' + out.length)

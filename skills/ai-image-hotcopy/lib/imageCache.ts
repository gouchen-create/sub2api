/**
 * 图片内容缓存 —— **同一张图再跑一次，不用再让视觉模型重读一遍**。
 *
 * 【为什么要有它】
 *   1. 拆解一次 30 秒上下、还花钱。实测里同一批参考图经常要跑第二遍
 *      （换个产品重跑、换个尺寸重跑、上次有一张失败要补）。第二遍完全没必要重读。
 *   2. 更要命的是**商品事实**：N 张参考图 = N 次拆解，每次都把我们的商品图重读一遍 ——
 *      费钱，而且每张图各自描述一次商品：第 1 张说"蝴蝶结靠背"、第 4 张可能就写成"圆角靠背"，
 *      **同一批里商品开始漂**。所以商品事实单独缓存一份，整批共用。
 *
 * 【存哪】`~/.chenshu-image/cache/<kind>/<sha256 前 24 位>.json`，跟着 lessons/profiles 一起。
 *   换台机器没带过来也没关系 —— 无非是重新读一次。
 *
 * 【两道闸门】单个缓存 30 天过期；每类最多留 300 个文件，旧的自动删。
 *   （所以不会像主人担心的那样"把磁盘撑满"。）
 *
 * 【怎么关】`--no-cache`（CLI）/ `no_cache`（MCP）关掉读取；想彻底清空就删 cache 目录。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { lessonsHome } from './lessons.ts'
import type { HotLayout } from './aiImageHot.ts'

const TTL_MS = 30 * 24 * 3600 * 1000
const MAX_FILES = 300

function cacheDir(kind: string): string {
  return path.join(lessonsHome(), 'cache', kind)
}

export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 24)
}

/** 本地文件的内容指纹；读不到就返回 null（调用方自动跳过缓存，不影响出图） */
export function hashFile(file: string | undefined): string | null {
  if (!file) return null
  try {
    return hashBytes(new Uint8Array(readFileSync(file)))
  } catch {
    return null
  }
}

/** 直链没法不下载就算指纹，拿网址本身当键 */
export function hashUrl(url: string | undefined): string | null {
  if (!url) return null
  return hashBytes(Buffer.from(url, 'utf8'))
}

export function cacheRead<T>(kind: string, key: string | null): T | null {
  if (!key) return null
  try {
    const file = path.join(cacheDir(kind), key + '.json')
    if (Date.now() - statSync(file).mtimeMs > TTL_MS) {
      rmSync(file, { force: true })
      return null
    }
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

export function cacheWrite(kind: string, key: string | null, value: unknown): void {
  if (!key) return
  try {
    mkdirSync(cacheDir(kind), { recursive: true })
    writeFileSync(path.join(cacheDir(kind), key + '.json'), JSON.stringify(value), 'utf8')
    const files = readdirSync(cacheDir(kind))
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, t: statSync(path.join(cacheDir(kind), f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const old of files.slice(MAX_FILES)) rmSync(path.join(cacheDir(kind), old.f), { force: true })
  } catch {
    // 缓存写失败不影响出图
  }
}

/**
 * **只跟"我们的商品图"有关**的那几项（跟参考图无关）。
 *
 * 抽出来单独缓存的价值：整批 N 张参考图共用同一份商品描述，
 * 不会再出现"第 1 张说蝴蝶结、第 4 张说圆角"这种批内漂移。
 */
export interface ProductFacts {
  structureLock: string
  silhouette: string
  ourColorName: string
  ourColorHex: string
  ourBrand: string
  ourCategory: string
  materialClass: string
  materialLock: string
}

export function pickProductFacts(layout: HotLayout): ProductFacts {
  return {
    structureLock: layout.structureLock || '',
    silhouette: layout.silhouette || '',
    ourColorName: layout.ourColorName || '',
    ourColorHex: layout.ourColorHex || '',
    ourBrand: layout.ourBrand || '',
    ourCategory: layout.ourCategory || '',
    materialClass: layout.materialClass || '',
    materialLock: layout.materialLock || '',
  }
}

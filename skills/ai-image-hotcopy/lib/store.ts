/**
 * 「越用越顺」的三件套：**记忆（profile）+ 流水账（history）+ 模板（template）**。
 *
 * 为什么要有这个：模型本身不会因为你用得多就变强。所谓"越用越顺"，
 * 只能靠**把上一轮的经验搬到模型外面**——记住你的偏好、记住出过什么、记住调好的脚本。
 *
 * 存放位置：`~/.chenshu-image/`（可用环境变量 CHENSHU_IMAGE_HOME 改）
 *   profile.json        具名档案：品牌 / 商品尺寸 / 默认模型 / 输出目录 / 常用图 …
 *   history.jsonl       每跑一次记一行（只记结果与路径，**不记密钥**）
 *   templates/<名>.json 调好的脚本，可下次直接复用（跳过拆解，省时省钱）
 *
 * ⚠️ **这里永远不存密钥**。密钥只从 codex 的 auth.json 或环境变量来（见 creds.ts）。
 */
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface Profile {
  name: string
  /** 商品图（本地路径或直链） */
  productImages?: string[]
  /** 同行参考图 */
  referenceImages?: string[]
  brand?: string
  productSize?: string
  market?: string
  language?: string
  model?: string
  visionModel?: string
  size?: string
  perCard?: number
  concurrency?: number
  outDir?: string
  /** 上次更新时间 */
  updatedAt: string
}

export interface HistoryEntry {
  at: string
  profile?: string
  baseUrl: string
  keySource: string
  /** 本次用的参考图 / 商品图（便于"复用上次"） */
  referenceImages: string[]
  productImages: string[]
  productSize?: string
  model?: string
  size?: string
  /** 总卡片数 / 成功数 */
  cards: number
  ok: number
  images: string[]
  warnings: string[]
  reportPath?: string
  /** 本次是不是 dry-run（没出图） */
  dryRun?: boolean
  elapsedMs?: number
}

export interface Template {
  name: string
  createdAt: string
  productImages: string[]
  referenceImages: string[]
  productSize?: string
  size?: string
  model?: string
  cards: Array<{ index: number; title: string; prompt: string; reference: number }>
}

export function homeDir(): string {
  const fromEnv = (process.env.CHENSHU_IMAGE_HOME || '').trim()
  return fromEnv || path.join(os.homedir(), '.chenshu-image')
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

function profileFile(): string {
  return path.join(homeDir(), 'profile.json')
}
function historyFile(): string {
  return path.join(homeDir(), 'history.jsonl')
}
function templateDir(): string {
  return path.join(homeDir(), 'templates')
}
function templateFile(name: string): string {
  // 名字里带路径分隔符会写到别处，直接拒掉（模板名是用户输入）
  const safe = name.replace(/[\\/:*?"<>|]/g, '_').trim()
  return path.join(templateDir(), `${safe}.json`)
}

/* ---------------- 档案 ---------------- */

export function loadProfiles(): Record<string, Profile> {
  try {
    const raw = readFileSync(profileFile(), 'utf8')
    const data = JSON.parse(raw) as Record<string, Profile>
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

/** 别名：给 CLI 用（语义上就是"列档案"）。 */
export function listProfiles(): Record<string, Profile> {
  return loadProfiles()
}

export function getProfile(name: string): Profile | null {
  return loadProfiles()[name] || null
}

export function saveProfile(profile: Profile): string {
  ensureDir(homeDir())
  const all = loadProfiles()
  all[profile.name] = { ...profile, updatedAt: new Date().toISOString() }
  writeFileSync(profileFile(), JSON.stringify(all, null, 2), 'utf8')
  return profileFile()
}

export function removeProfile(name: string): boolean {
  const all = loadProfiles()
  if (!(name in all)) return false
  delete all[name]
  ensureDir(homeDir())
  writeFileSync(profileFile(), JSON.stringify(all, null, 2), 'utf8')
  return true
}

/* ---------------- 流水账 ---------------- */

export function appendHistory(entry: HistoryEntry): void {
  ensureDir(homeDir())
  appendFileSync(historyFile(), JSON.stringify(entry) + '\n', 'utf8')
}

export function listHistory(limit = 10): HistoryEntry[] {
  try {
    const lines = readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean)
    const items: HistoryEntry[] = []
    for (const line of lines) {
      try { items.push(JSON.parse(line) as HistoryEntry) } catch { /* 坏行跳过，不让它毁掉整个历史 */ }
    }
    return items.slice(-limit).reverse() // 最新在前
  } catch {
    return []
  }
}

/* ---------------- 模板 ---------------- */

export function saveTemplate(template: Template): string {
  ensureDir(templateDir())
  const file = templateFile(template.name)
  writeFileSync(file, JSON.stringify(template, null, 2), 'utf8')
  return file
}

export function getTemplate(name: string): Template | null {
  try {
    return JSON.parse(readFileSync(templateFile(name), 'utf8')) as Template
  } catch {
    return null
  }
}

export function listTemplates(): Array<{ name: string; createdAt: string; cards: number }> {
  try {
    return readdirSync(templateDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const t = JSON.parse(readFileSync(path.join(templateDir(), f), 'utf8')) as Template
          return { name: t.name || f.replace(/\.json$/, ''), createdAt: t.createdAt, cards: (t.cards || []).length }
        } catch {
          return { name: f.replace(/\.json$/, ''), createdAt: '', cards: 0 }
        }
      })
  } catch {
    return []
  }
}

export function removeTemplate(name: string): boolean {
  const file = templateFile(name)
  if (!existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}

/** 人话版的路径说明（doctor / 报错里用）。 */
export function storeLocation(): string {
  return homeDir()
}

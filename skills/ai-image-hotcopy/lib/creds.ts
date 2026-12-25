/**
 * 钥匙从哪来 —— **优先用 codex 自己的凭据**，让用户什么都不用填。
 *
 * 为什么这么做：codex 早就配好了「站点地址 + 一把密钥」（\`~/.codex/config.toml\` 的
 * \`model_providers.xxx.base_url\` + \`~/.codex/auth.json\` 的 \`OPENAI_API_KEY\`）。
 * 我们的技能既然跑在 codex 里，就应该**直接复用**它，而不是再让用户手填一遍密钥。
 *
 * 优先级（从高到低）：
 *   1. 显式传进来的参数（CLI 的 --key/--base-url、MCP 的 env）
 *   2. 环境变量 SUB2API_IMAGE_KEY / SUB2API_BASE_URL
 *   3. **codex 自己的凭据**（auth.json + config.toml）
 *   4. 内置默认站点
 *
 * 注意：能不能"生图"、能不能"看图"，取决于**这把密钥所在分组**有没有开对应能力，
 * 不是本文件能决定的。跑 \`node bin/hotcopy.ts doctor\` 会把缺哪一项直接说出来。
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface CredentialSource {
  apiKey: 'param' | 'env' | 'file' | 'codex-auth' | 'none'
  baseUrl: 'param' | 'env' | 'file' | 'codex-config' | 'default'
  /** codex 配置的绝对路径，方便排查 */
  codexHome?: string
  /** codex 当前选用的模型名（可当视觉模型用） */
  codexModel?: string
}

export interface ResolvedCredentials {
  /** 主钥匙：默认就是 **codex 自己那把** */
  apiKey: string
  baseUrl: string
  source: CredentialSource
  /**
   * 备用钥匙：主钥匙没这个能力时自动顶上（见 gateway 的 keyCandidates）。
   * 来源只有环境变量 —— 因为它就是"主钥匙不行时的兜底"，不该有别的花样。
   */
  fallbackImageKey: string
  fallbackVisionKey: string
  /** 视觉钥匙（环境变量或本地密钥文件里给的；没给就用主钥匙） */
  visionKey?: string
  /** 视觉模型（默认 gemini-4-argon） */
  visionModel?: string
  /** 生图模型（默认 gpt-image-2） */
  imageModel?: string
  /** 对话/Agent 用的模型（默认 gpt-5.6-sol） */
  agentModel?: string
}

export const DEFAULT_BASE = 'https://chenshuapi.com'

/** codex 的家目录：优先 CODEX_HOME，其次 ~/.codex */
export function codexHome(): string {
  const fromEnv = (process.env.CODEX_HOME || '').trim()
  return fromEnv || path.join(os.homedir(), '.codex')
}

/** 极简 TOML 取值：只认我们要的几个键（够用就行，不引第三方库）。 */
function parseCodexToml(text: string): { model?: string; provider?: string; providers: Record<string, { base_url?: string; wire_api?: string }> } {
  const result: { model?: string; provider?: string; providers: Record<string, { base_url?: string; wire_api?: string }> } = { providers: {} }
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const header = line.match(/^\[([^\]]+)\]$/)
    if (header) {
      section = header[1].trim()
      if (section.startsWith('model_providers.')) {
        const id = section.slice('model_providers.'.length).replace(/^"|"$/g, '')
        result.providers[id] = result.providers[id] || {}
      }
      continue
    }
    const kv = line.match(/^([A-Za-z0-9_"-]+)\s*=\s*(.+)$/)
    if (!kv) continue
    const key = kv[1].replace(/^"|"$/g, '')
    const value = kv[2].trim().replace(/^["']|["']$/g, '')
    if (!section) {
      if (key === 'model') result.model = value
      if (key === 'model_provider') result.provider = value
      continue
    }
    if (section.startsWith('model_providers.')) {
      const id = section.slice('model_providers.'.length).replace(/^"|"$/g, '')
      result.providers[id] = result.providers[id] || {}
      if (key === 'base_url') result.providers[id].base_url = value
      if (key === 'wire_api') result.providers[id].wire_api = value
    }
  }
  return result
}

/** 读 codex 的 auth.json，取 OPENAI_API_KEY。读不到就返回空串（不抛错）。 */
export function codexApiKey(home = codexHome()): string {
  try {
    const raw = readFileSync(path.join(home, 'auth.json'), 'utf8')
    const data = JSON.parse(raw) as Record<string, unknown>
    const key = data.OPENAI_API_KEY ?? data.api_key ?? data.OPENAI_API_KEY_HEADER
    return typeof key === 'string' ? key.trim() : ''
  } catch {
    return ''
  }
}

/** 读 codex 的 config.toml，取当前 provider 的 base_url 与当前模型名。 */
export function codexProviderInfo(home = codexHome()): { baseUrl: string; model: string } {
  try {
    const parsed = parseCodexToml(readFileSync(path.join(home, 'config.toml'), 'utf8'))
    // 只有 wire_api=responses 的自定义 provider 才带 base_url；优先取 model_provider 指向的那个。
    const wanted = parsed.provider ? parsed.providers[parsed.provider] : undefined
    const fallback = Object.values(parsed.providers).find((p) => p.base_url)
    const baseUrl = (wanted?.base_url || fallback?.base_url || '').trim()
    return { baseUrl: baseUrl.replace(/\/+$/, ''), model: (parsed.model || '').trim() }
  } catch {
    return { baseUrl: '', model: '' }
  }
}

export interface ResolveOptions {
  apiKey?: string
  baseUrl?: string
  /** 关掉 codex 兜底（测试用） */
  noCodexFallback?: boolean
}

/**
 * 按优先级解析出「一把钥匙 + 一个站点」。
 *
 * 因为**只解析一把钥匙**，所以默认情况下：拆解和出图用的是同一把。
 * 想分开（例如 codex 的分组不能生图）就显式传 imageKey/visionKey —— 见 gateway.GatewayConfig。
 */
/**
 * 本地密钥文件：`~/.chenshu-image/credentials.json`。
 *
 * 【2026-11-16 主人问"怎么放到别的电脑上用"】
 * 别的电脑上**可能根本没装 Codex**，那就读不到 codex 的 auth.json。
 * 所以支持一个自己的小文件，安装脚本会引导填一次：
 *   { "baseUrl": "https://chenshuapi.com", "imageKey": "sk-…", "visionKey": "sk-…", "visionModel": "gemini-4-argon" }
 * 优先级：命令行参数 > 环境变量 > 这个文件 > codex 的 auth.json > 默认站。
 *
 * ⚠️ 这个文件里是**明文密钥**，只放在本机用户目录，别提交、别外发。
 */
export function credentialsFile(home = credentialsHome()): string {
  return path.join(home, 'credentials.json')
}

function credentialsHome(): string {
  const fromEnv = (process.env.CHENSHU_IMAGE_HOME || '').trim()
  return fromEnv || path.join(os.homedir(), '.chenshu-image')
}

export function readCredentialsFile(home?: string): { baseUrl: string; imageKey: string; visionKey: string; visionModel: string; imageModel: string; agentModel: string } {
  const file = credentialsFile(home)
  try {
    // PowerShell 的 Set-Content -Encoding UTF8 会带 BOM，JSON.parse 见到 BOM 会直接抛
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const data = JSON.parse(raw) as Record<string, unknown>
    return {
      baseUrl: String(data.baseUrl ?? '').trim(),
      imageKey: String(data.imageKey ?? '').trim(),
      visionKey: String(data.visionKey ?? '').trim(),
      visionModel: String(data.visionModel ?? '').trim(),
      imageModel: String(data.imageModel ?? '').trim(),
      agentModel: String(data.agentModel ?? '').trim(),
    }
  } catch {
    return { baseUrl: '', imageKey: '', visionKey: '', visionModel: '', imageModel: '', agentModel: '' }
  }
}

export function writeCredentialsFile(
  input: { baseUrl?: string; imageKey?: string; visionKey?: string; visionModel?: string; imageModel?: string; agentModel?: string },
  home?: string,
): string {
  const dir = home || credentialsHome()
  mkdirSync(dir, { recursive: true })
  const file = credentialsFile(dir)
  const current = readCredentialsFile(dir)
  const next = {
    baseUrl: (input.baseUrl ?? current.baseUrl) || 'https://chenshuapi.com',
    imageKey: input.imageKey ?? current.imageKey,
    visionKey: input.visionKey ?? current.visionKey,
    visionModel: input.visionModel ?? current.visionModel,
    imageModel: input.imageModel ?? current.imageModel,
    agentModel: input.agentModel ?? current.agentModel,
  }
  writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  return file
}

export function resolveCredentials(options: ResolveOptions = {}): ResolvedCredentials {
  const source: CredentialSource = { apiKey: 'none', baseUrl: 'default' }

  let apiKey = (options.apiKey || '').trim()
  if (apiKey) source.apiKey = 'param'
  else {
    apiKey = (process.env.SUB2API_IMAGE_KEY || '').trim()
    if (apiKey) source.apiKey = 'env'
  }

  let baseUrl = (options.baseUrl || '').trim()
  if (baseUrl) source.baseUrl = 'param'
  else {
    baseUrl = (process.env.SUB2API_BASE_URL || '').trim()
    if (baseUrl) source.baseUrl = 'env'
  }

  // 视觉钥匙 / 视觉模型：环境变量优先，其次本地密钥文件
  let visionKey = (process.env.SUB2API_VISION_KEY || '').trim()
  let visionModel = (process.env.SUB2API_VISION_MODEL || '').trim()
  let imageModel = (process.env.SUB2API_IMAGE_MODEL || '').trim()
  let agentModel = (process.env.SUB2API_AGENT_MODEL || '').trim()

  /*
   * 本地密钥文件 `~/.chenshu-image/credentials.json`。
   * 【为什么有它】别的电脑上**可能根本没装 Codex** → 读不到 codex 的 auth.json，
   * 那就完全没法用。所以支持一个自己的小文件，安装脚本会引导填一次。
   * 优先级：参数 > 环境变量 > 这个文件 > codex 的 auth.json > 默认站。
   */
  const fromFile = readCredentialsFile()
  if (!apiKey && fromFile.imageKey) {
    apiKey = fromFile.imageKey
    source.apiKey = 'file'
  }
  if (!baseUrl && fromFile.baseUrl) {
    baseUrl = fromFile.baseUrl
    source.baseUrl = 'file'
  }
  if (!visionKey && fromFile.visionKey) visionKey = fromFile.visionKey
  if (!visionModel && fromFile.visionModel) visionModel = fromFile.visionModel
  if (!imageModel && fromFile.imageModel) imageModel = fromFile.imageModel
  if (!agentModel && fromFile.agentModel) agentModel = fromFile.agentModel

  const home = codexHome()
  let codexModel = ''
  if (!options.noCodexFallback) {
    const info = codexProviderInfo(home)
    codexModel = info.model
    if (!apiKey) {
      const fromCodex = codexApiKey(home)
      if (fromCodex) {
        apiKey = fromCodex
        source.apiKey = 'codex-auth'
      }
    }
    if (!baseUrl && info.baseUrl) {
      baseUrl = info.baseUrl
      source.baseUrl = 'codex-config'
    }
  }
  source.codexHome = home
  source.codexModel = codexModel

  if (!baseUrl) {
    baseUrl = DEFAULT_BASE
    source.baseUrl = 'default'
  }

  // 备用钥匙：只从环境变量取。空就空着（主钥匙够用的时候不需要它）。
  const fallbackImageKey = (process.env.SUB2API_FALLBACK_IMAGE_KEY || '').trim()
  const fallbackVisionKey = (process.env.SUB2API_FALLBACK_VISION_KEY || '').trim()

  return {
    apiKey,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    source,
    fallbackImageKey,
    fallbackVisionKey,
    visionKey: visionKey || undefined,
    visionModel: visionModel || undefined,
    imageModel: imageModel || undefined,
    agentModel: agentModel || undefined,
  }
}

/** 打码后的密钥，用来在日志 / 报告里显示"用的是哪一把"。 */
/** 一把钥匙都没有时，教主人怎么给（三个办法，从省事到正式）。 */
export function noKeyHint(): string {
  return [
    '没找到密钥。三种给法（挑一种）：',
    '  ① 双击包里的 setup-key.bat（填一次，存在 ~/.chenshu-image/credentials.json）',
    '  ② 设环境变量 SUB2API_IMAGE_KEY=（临时用）',
    '  ③ 装了 Codex 并登录过 → 会自动用 Codex 的密钥，不用填',
    '密钥在 辰数后台 → API 密钥 里复制（形如 sk-…）。',
  ].join('\n')
}

export function maskKey(key: string): string {
  const value = (key || '').trim()
  if (!value) return '(空)'
  if (value.length <= 12) return value.slice(0, 4) + '****'
  return value.slice(0, 6) + '****' + value.slice(-4) + `（${value.length} 字符）`
}

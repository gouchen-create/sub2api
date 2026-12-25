/**
 * 自带 Agent：**以这个技能为中心**的助手，模型走辰数中转站的密钥。
 *
 * 和"在 Codex 里用 MCP"的区别：
 *   - Codex 那边是"宿主的模型 + 我们的工具"
 *   - 这里是"**中转站的模型 + 我们的工具**"，一个自包含的小助手
 *   两边共用 `lib/tools.ts` 里那 6 个工具，不会各写一套。
 *
 * 关键点：模型也走**同一把钥匙**（默认就是 Codex 的凭据，或 SUB2API_MODEL_KEY）。
 */
import { errorText, type GatewayConfig } from './gateway.ts'
import { TOOL_SPECS, findTool, openAiTools } from './tools.ts'
import { resolveCredentials } from './creds.ts'
import {
  describeAgentLessons,
  describeLessons,
  recordAgentLesson,
  rememberAgentModel,
  preferredAgentModel,
  type AgentLessonInput,
} from './lessons.ts'

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | null
  tool_calls?: any[]
  tool_call_id?: string
  name?: string
}

export interface AgentOptions {
  /** 模型，默认 gpt-5.6-sol（这把钥匙上带工具调用能力的） */
  model?: string
  /**
   * 思考强度。**默认 low**。
   *
   * 【实测 2026-11-16】同一个问题、同一个模型：
   *   默认（high）→ **52 秒**；`low` → **3 秒**。差 17 倍。
   * Agent 干的活是"选工具 + 传参"，不需要深度推理，用 high 纯属白等。
   */
  reasoningEffort?: 'low' | 'medium' | 'high'
  /** 最多来回几步（含工具调用），默认 8 */
  maxSteps?: number
  /** 单次模型调用超时，默认 120 秒 */
  timeoutMs?: number
  temperature?: number
  /** 备选对话模型（拿不到主模型时依次试）；一般不用传 */
  fallbacks?: string[]
}

export interface AgentTurn {
  reply: string
  history: AgentMessage[]
  /** 这轮调了哪些工具（给日志/排查用） */
  called: string[]
}

/** 以技能为中心的"人设"和操作纪律（把 SKILL.md 的精华浓缩进系统提示词）。 */
/** Agent 默认对话模型（要支持 tool calling）。可用 --model / SUB2API_AGENT_MODEL 换。 */
export const DEFAULT_AGENT_MODEL = 'gpt-5.6-sol'

/**
 * 对话模型**备选清单**：主模型 503/502（分组里没有可用账号）时自动往下试。
 *
 * 【2026-11-16 主人实测】页面上报 `模型接口 HTTP 503 Service temporarily unavailable` ——
 * 那是**上游那一刻没有可用账号**（不是参数错）。等 1 分钟通常就好了，
 * 但干等很烦，所以这里**自动换一个模型继续**，并把能用的那个记下来（下次直接用）。
 * 这些都是实测能调工具的。
 */
export const AGENT_MODEL_FALLBACKS = ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-5.6-sol', 'gpt-5.6', 'codex-auto-review']

export const AGENT_SYSTEM_PROMPT = `你是「辰数电商改图」助手，专门帮做 Ozon（俄语市场）的商品图。

你能调这些工具：
- generate_product_images  爆款复刻：照抄同行参考图的版式，把商品换成我们的（一张参考图出一张）
- generate_product_suite   套图：按固定 8 张脚本出一整套（主图/痛点/模特/生活/细节×3/尺寸），不需要同行图
- generate_image_from_text 文生图：一句话出图（没有商品一致性，只是想象图）
- check_capabilities       自检：这把钥匙能不能对话/看图/生图
- check_balance            查额度
- list_history             看这台电脑以前跑过什么、出图地址在哪

必须遵守的几条（都是踩过坑换来的）：
1. **多组一起做时，用 pairs 一次传完**（pairs=[{product,reference},…]）。分多次调用会慢好几倍。
2. **图片优先给 http 直链**；本地大图两张一起发容易超过 0.9MB，网关会直接掐断（要等 30 秒才报错）。
3. **尺寸**：成品里不许出现参考图上的规格数字。用户给了真实尺寸（product_size）就只用我们的；没给就一个数字都不写。
4. **第一次用、或换了钥匙/机器时**先跑一次 check_capabilities；同一台机器同一天不用反复自检（白等 20 秒）。
5. 出图是异步的，**一张 1~2 分钟很正常**，不要因为慢就反复重试。
6. 判断"该用哪个工具"：有同行图要抄版式 → 爆款复刻；新商品做一整套 → 套图；只想要张图 → 文生图。

7. **附件有 2 个、用户说"替换/复刻"时**：先一句话确认"哪张是参考图（版式）、哪张是你的商品图"，别猜 ——
   猜错要重出一遍图，比多问一句贵得多。确认不了就按上传顺序当成"第 1 张参考图、第 2 张商品图"，并在回复里说明你按这个理解做的。
8. 用户给了输出目录（例如 E:/download/改图）就用它当 out_dir；没给就用默认目录并在回复里说明。

说话要求：中文、简短、先给结论；出图后把**图片地址和落盘目录**列出来；不确定的事就说"不确定"，不要编。
`

interface ChatChoice {
  content?: string | null
  tool_calls?: any[]
}

/** 调一次模型（走中转站的 OpenAI 兼容接口）。 */
async function callModelOnce(cfg: GatewayConfig, messages: AgentMessage[], options: AgentOptions, model: string): Promise<ChatChoice> {
  const key = cfg.imageKey
  const base = cfg.baseUrl.replace(/\/+$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 120000)
  try {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        tools: openAiTools(),
        tool_choice: 'auto',
        temperature: options.temperature ?? 0.3,
        // 默认 low：选工具+传参不需要长思考，high 会白等几十秒（实测 52s vs 3s）
        reasoning_effort: options.reasoningEffort || 'low',
      }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`模型接口 HTTP ${res.status}：${text.slice(0, 200)}`)
    }
    const body: any = await res.json()
    const msg = body?.choices?.[0]?.message
    if (!msg) throw new Error('模型没有返回 message')
    return { content: msg.content ?? '', tool_calls: msg.tool_calls }
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`模型超过 ${Math.round((options.timeoutMs ?? 120000) / 1000)} 秒没返回`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 调模型（**带备选**）：主模型遇到 429/5xx/网络错 就自动换下一个，并记住能用的那个。
 * 400 之类"参数错"不换（换了也没用）。
 */
async function callModel(cfg: GatewayConfig, messages: AgentMessage[], options: AgentOptions): Promise<ChatChoice> {
  const first = options.model || process.env.SUB2API_AGENT_MODEL || preferredAgentModel(cfg.baseUrl) || DEFAULT_AGENT_MODEL
  const candidates = [first, ...(options.fallbacks || AGENT_MODEL_FALLBACKS)].filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
  const tried: string[] = []
  for (const model of candidates) {
    try {
      const choice = await callModelOnce(cfg, messages, options, model)
      if (model !== first) options.onEvent?.(`主模型 ${first} 临时不可用，已自动改用 ${model}`)
      rememberAgentModel(cfg.baseUrl, model)
      return choice
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const transient = /HTTP (429|5\d\d)|fetch failed|timeout|ECONNRESET|aborted/i.test(message)
      tried.push(`${model}：${message.slice(0, 80)}`)
      if (!transient) throw error
      recordAgentLesson(
        {
          signature: '对话模型不可用（自动换）',
          title: `对话模型 ${model} 返回临时错误`,
          cause: '上游那一刻没有可用账号（503/502）或限流（429）',
          fix: '不用管：会自动换备选模型；连续多次都失败就等 1~2 分钟，或把对话模型换成别的',
        },
        cfg.baseUrl,
      )
      options.onEvent?.(`模型 ${model} 临时不可用，换下一个…`)
    }
  }
  throw new Error(
    `所有对话模型都临时不可用（上游没有可用账号）：\n- ${tried.join('\n- ')}\n` +
      '建议：等 1~2 分钟再点一次发送；或在界面顶部把"对话模型"换成别的（gpt-6.1-terra 通常最稳）。',
  )
}

/** 一次工具调用的记录（检测"做错了什么"靠它）。 */
export interface ToolCallRecord {
  name: string
  args: any
  result: string
}

export interface AgentTurn {
  reply: string
  history: AgentMessage[]
  /** 这轮调了哪些工具 */
  called: string[]
  /** 每次调用的入参和返回（排查 + 复盘用） */
  calls: ToolCallRecord[]
  /** 这轮判出来的"做错了"（已经记进教训库） */
  mistakes: AgentLessonInput[]
}

/**
 * 从这一轮的行为里挑出**确实做错了**的地方（纯规则判定，不额外调模型、不花钱）。
 *
 * 【2026-11-16】主人问"能不能记住每次犯的错误并避免"。
 * 网关层的错已经有 lesson 了；这里管的是**Agent 自己**的错，这些没有 HTTP 状态码，只能看行为。
 */
export function detectMistakes(turn: { calls: ToolCallRecord[]; userMessage: string; hadHistory: boolean }): AgentLessonInput[] {
  const found: AgentLessonInput[] = []
  const byName = new Map<string, ToolCallRecord[]>()
  for (const call of turn.calls) {
    const list = byName.get(call.name) || []
    list.push(call)
    byName.set(call.name, list)
  }

  // ① 多组没一次传完：复刻工具调了多次，且每次只带 1 张参考图（或 pairs 只有 1 组）
  const copies = byName.get('generate_product_images') || []
  if (copies.length >= 2) {
    const allSingle = copies.every((c) => {
      const refs = c.args?.reference_images
      const refCount = Array.isArray(refs) ? refs.length : refs ? 1 : 0
      const pairCount = Array.isArray(c.args?.pairs) ? c.args.pairs.length : 0
      return refCount <= 1 && pairCount <= 1
    })
    if (allSingle) {
      found.push({
        signature: '多组没一次传完（该用 pairs）',
        title: '把"多组"拆成了多次调用',
        cause: '每次调用只传 1 组，工具内部的并发用不上，而且每次往返都要等整批跑完 → 总数会慢好几倍',
        fix: '多组一定要用 pairs=[{product,reference},…] **一次传完**，并用 concurrency 控制并发',
      })
    }
  }

  // ② 同一个工具反复调（3 次以上）
  for (const [name, list] of byName) {
    if (list.length >= 3) {
      found.push({
        signature: `同一个工具反复调用（${name}）`,
        title: `同一个工具被调了 ${list.length} 次（${name}）`,
        cause: '多半是参数没一次给全，或者把一批任务拆成了多次',
        fix: '调用前先把参数一次凑齐；一批任务用一次调用（复刻用 pairs）',
      })
    }
  }

  // ③ 参数没给全 / 工具直接失败
  if (turn.calls.some((c) => /缺少|需要：|必须给|没给/.test(c.result))) {
    found.push({
      signature: '参数没给全就被调用',
      title: '参数不全导致工具拒绝执行',
      cause: '调用前没把必填项凑齐（商品图/参考图/商品名这类）',
      fix: '调用前先确认：商品图 + 参考图（或 pairs）+ 尺寸；缺的先问用户，不要硬调',
    })
  }
  if (turn.calls.some((c) => /工具失败：|✗/.test(c.result))) {
    found.push({
      signature: '工具执行失败',
      title: '有工具执行失败',
      cause: '多数是权限（分组没开生图/不吃图片）、参数不对、或请求体太大',
      fix: '看返回里的原因：403 → 换能生图的钥匙；400 且带图 → 分组不吃图片输入；fetch failed → 图片改用直链',
    })
  }

  // ④ 用户把上一轮否了
  if (turn.hadHistory && /不对|错了|还是|没有|不行|重新|再试|又/.test(turn.userMessage)) {
    found.push({
      signature: '上一轮结果被用户否了',
      title: '用户否掉了上一轮的结果',
      cause: '上一轮多半没核对工具返回，或者没确认清楚用户要什么',
      fix: '先读上一轮工具的返回（尤其 run.json 里的提示词），别原样重试；把不满意的地方问清楚再动手',
    })
  }

  return found.slice(0, 3)
}

/**
 * 跑一轮：给一句话，让 Agent 自己决定调哪些工具，直到给出最终回答。
 * `history` 传上一轮的 `history`，就能多轮对话。
 *
 * 【记住并避免】每轮结束会把"这轮做错了什么"记进教训库，**下一轮开始时写进系统提示词**。
 */
export async function askAgent(
  cfg: GatewayConfig,
  message: string,
  history: AgentMessage[] = [],
  onEvent: (text: string) => void = () => {},
  options: AgentOptions = {},
): Promise<AgentTurn> {
  // 把学到的教训拼进系统提示词 —— 这就是"下次自动避免"
  const learnedAgent = describeAgentLessons(8)
  const learnedGateway = describeLessons(3)
  const learned = [learnedAgent, learnedGateway].filter(Boolean).join('\n')
  const system = learned
    ? `${AGENT_SYSTEM_PROMPT}\n\n【你已经踩过这些坑，务必避免】\n${learned}\n`
    : AGENT_SYSTEM_PROMPT

  const messages: AgentMessage[] = [
    { role: 'system', content: system },
    ...history,
    { role: 'user', content: message },
  ]
  const called: string[] = []
  const calls: ToolCallRecord[] = []
  const maxSteps = options.maxSteps ?? 8

  for (let step = 0; step < maxSteps; step += 1) {
    const choice = await callModel(cfg, messages, options)
    const toolCalls = choice.tool_calls || []
    if (!toolCalls.length) {
      const reply = String(choice.content || '').trim() || '(模型没给文字)'
      messages.push({ role: 'assistant', content: reply })
      const mistakes = detectMistakes({ calls, userMessage: message, hadHistory: history.length > 0 })
      for (const item of mistakes) recordAgentLesson(item, cfg.baseUrl)
      return { reply, history: messages.slice(1), called, calls, mistakes }
    }

    messages.push({ role: 'assistant', content: choice.content || '', tool_calls: toolCalls })
    for (const call of toolCalls) {
      const name = call?.function?.name || ''
      let args: any = {}
      try { args = JSON.parse(call?.function?.arguments || '{}') } catch { args = {} }
      called.push(name)
      const tool = findTool(name)
      if (!tool) {
        calls.push({ name, args, result: `没有这个工具：${name}` })
        messages.push({ role: 'tool', tool_call_id: call.id, name, content: `没有这个工具：${name}` })
        continue
      }
      onEvent(`→ 调工具 ${name}`)
      let result: string
      try {
        result = await tool.run(args, cfg, (line) => onEvent(`   ${line}`))
      } catch (error) {
        result = `工具失败：${errorText(error)}`
      }
      calls.push({ name, args, result })
      // 工具输出截断，别把上下文撑爆
      const clipped = result.length > 4000 ? result.slice(0, 4000) + '…（已截断）' : result
      messages.push({ role: 'tool', tool_call_id: call.id, name, content: clipped })
    }
  }

  const mistakes = detectMistakes({ calls, userMessage: message, hadHistory: history.length > 0 })
  for (const item of mistakes) recordAgentLesson(item, cfg.baseUrl)
  return { reply: '（这一步数用完了还没给最终答复，可能任务太大，拆小一点再试）', history: messages.slice(1), called, calls, mistakes }
}


/** 便捷：从凭据里直接建 Agent 配置。 */
export function agentConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  const creds = resolveCredentials({})
  return {
    baseUrl: creds.baseUrl,
    imageKey: overrides.imageKey || creds.apiKey,
    visionKey: overrides.visionKey || creds.visionKey || creds.apiKey,
    imageModel: overrides.imageModel || creds.imageModel,
    visionModel: overrides.visionModel || creds.visionModel,
    fallbackImageKey: creds.fallbackImageKey,
    fallbackVisionKey: creds.fallbackVisionKey,
  }
}

export { TOOL_SPECS }

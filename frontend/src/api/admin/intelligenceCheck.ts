/**
 * Admin Intelligence Check API endpoints
 * 「智力检测」（鹈鹕测试）：按账号跑一次绘图题，记录作品原文；
 * 通过与否不再自动判定，由管理员人工评审（见 reviewRun）。
 */

import { apiClient } from '../client'
import type {
  CreateIntelligenceCheckRunRequest,
  IntelligenceCheckListParams,
  IntelligenceCheckRun,
  PaginatedResponse
} from '@/types'

/** 人工评审结论：pass = 通过，fail = 不通过。 */
export type IntelligenceCheckReviewVerdict = 'pass' | 'fail'

/** 预览用的协议：Claude messages / OpenAI Responses / Chat Completions。 */
export type IntelligenceCheckPreviewProtocol = 'claude' | 'responses' | 'chat'

/**
 * 「按当前设置/账号配置，这次跑测会发给上游什么」的只读快照（2026-12-15）。
 * body 是后端用**真实跑测同一个构造函数**拼出来的请求体，所以可以和实际发出的逐字对照。
 */
export interface IntelligenceCheckPayloadPreview {
  protocol: IntelligenceCheckPreviewProtocol
  /** 实际会打的协议路径，例如 /v1/messages */
  endpoint: string
  /** 这次会用哪个模型（账号级优先，其次全局） */
  model: string
  /** 最终请求体（已含题面 / 系统提示词 / 额外请求体 / 上限 / 强度 / 流式） */
  body: unknown
}

/**
 * 取「会发出的请求体」预览。只读，不发任何上游请求。
 *
 * - 给 accountId：按该账号的真实协议推断（Claude / Responses / Chat）；
 * - 不给：必须用 protocol 指定一个。
 */
async function previewPayload(params: {
  accountId?: number | null
  protocol?: IntelligenceCheckPreviewProtocol
}): Promise<IntelligenceCheckPayloadPreview> {
  const { data } = await apiClient.get<IntelligenceCheckPayloadPreview>(
    '/admin/intelligence-check/payload-preview',
    {
      params: {
        ...(params.accountId ? { account_id: params.accountId } : {}),
        ...(params.protocol ? { protocol: params.protocol } : {})
      }
    }
  )
  return data
}

/**
 * 一次人工评审的结果。
 *
 * 后端返回的是 `{ run, status_sync }`：评审判定本身在 run 里，
 * 联动（禁用/恢复渠道）在 status_sync 里。
 *
 * 2026-12-22 起「不通过」不再只是把账号标成异常，而是**禁用**这条上游渠道，
 * 并自动写下一句封禁理由（`ban_reason`，同时落库到账号的 error_message）。
 */
export interface IntelligenceCheckStatusSync {
  /** 全局联动开关是否打开。 */
  enabled: boolean
  /** 本次是否真的改了账号（状态或理由有变化）。 */
  applied: boolean
  account_id: number
  previous_status: string
  account_status: string
  /** 自动生成的封禁理由；只有「不通过 → 禁用」时才非空。 */
  ban_reason: string
  /**
   * 禁用之后自动换渠道补跑的那条记录（2026-12-23）。
   * >0 表示已经在别的渠道上建好了一条 queued 记录（跑测在后台执行）。
   */
  auto_redo_run_id: number
  /** 自动换渠道换到了哪个账号。 */
  auto_redo_account_id: number
  /** 没换成功时的原因（例如「全平台只有这一条渠道」）；禁用本身照常生效。 */
  auto_redo_warning: string
}

export interface IntelligenceCheckReviewResult {
  run: IntelligenceCheckRun
  status_sync: IntelligenceCheckStatusSync
  /**
   * 兼容字段：视图里一直按这个布尔判断要不要说「已联动账号状态」。
   * 由 reviewRun 从 status_sync.applied 推出来，后端不再单独下发。
   */
  status_synced: boolean
  /** 删掉的旧字段保留为可选，避免老代码读到 undefined 崩掉。 */
  account_status?: string | null
  /** 自动生成的封禁理由（不通过时非空）。 */
  ban_reason: string
  /** 禁用后自动换渠道补跑的那条记录 id（0 = 没补，原因见 auto_redo_warning）。 */
  auto_redo_run_id: number
  auto_redo_account_id: number
  auto_redo_warning: string
}

/**
 * 分页查询跑测记录（按创建时间倒序）
 * @param params - 分页与过滤条件
 */
export async function listRuns(
  params: IntelligenceCheckListParams = {}
): Promise<PaginatedResponse<IntelligenceCheckRun>> {
  const { data } = await apiClient.get<PaginatedResponse<IntelligenceCheckRun>>(
    '/admin/intelligence-check/runs',
    { params }
  )
  return data
}

/**
 * 查询单条跑测记录
 * @param id - 跑测记录 ID
 */
export async function getRun(id: number): Promise<IntelligenceCheckRun> {
  const { data } = await apiClient.get<IntelligenceCheckRun>(`/admin/intelligence-check/runs/${id}`)
  return data
}

/**
 * 取作品原文。
 * 后端以 text/plain 返回且带禁止脚本的 CSP，这里必须显式声明 responseType 并禁用
 * axios 的默认 JSON 解析，否则 HTML 会被当成 JSON 解析失败。
 * @param id - 跑测记录 ID
 */
export async function getArtifact(id: number): Promise<string> {
  const { data } = await apiClient.get<string>(`/admin/intelligence-check/runs/${id}/artifact`, {
    responseType: 'text',
    transformResponse: [(value: string) => value]
  })
  return typeof data === 'string' ? data : ''
}

/**
 * 手动触发一次跑测（立即返回 queued 记录，跑测在后台执行）
 * @param payload - 触发请求
 */
export async function createRun(
  payload: CreateIntelligenceCheckRunRequest
): Promise<IntelligenceCheckRun> {
  const { data } = await apiClient.post<IntelligenceCheckRun>(
    '/admin/intelligence-check/runs',
    payload
  )
  return data
}

/**
 * 人工评审一次跑测（管理员专属，普通用户侧永不调用）。
 *
 * 评审为「不通过」时，后端会按全局开关**禁用这条上游渠道**并自动生成封禁理由
 * （2026-12-22 主人要求）；这里把 `{run, status_sync}` 摊平成视图一直在用的形状。
 *
 * @param runId - 跑测记录 ID
 * @param verdict - 评审结论
 */
export async function reviewRun(
  runId: number,
  verdict: IntelligenceCheckReviewVerdict
): Promise<IntelligenceCheckReviewResult> {
  const { data } = await apiClient.patch<{
    run: IntelligenceCheckRun
    status_sync?: IntelligenceCheckStatusSync
  }>(`/admin/intelligence-check/runs/${runId}/review`, { verdict })
  const sync: IntelligenceCheckStatusSync = data.status_sync ?? {
    enabled: false,
    applied: false,
    account_id: data.run?.account_id ?? 0,
    previous_status: '',
    account_status: '',
    ban_reason: '',
    auto_redo_run_id: 0,
    auto_redo_account_id: 0,
    auto_redo_warning: ''
  }
  return {
    run: data.run,
    status_sync: sync,
    // ⚠️ 以前视图读的是扁平的 status_synced，而接口一直只给 status_sync ——
    // 于是「已联动账号状态」那句提示从来没出现过。这里统一由 applied 推出来。
    status_synced: sync.applied,
    account_status: sync.account_status || null,
    ban_reason: sync.ban_reason ?? '',
    auto_redo_run_id: sync.auto_redo_run_id ?? 0,
    auto_redo_account_id: sync.auto_redo_account_id ?? 0,
    auto_redo_warning: sync.auto_redo_warning ?? ''
  }
}

/**
 * 「重做（换渠道复检）」的计划（2026-12-22）。
 *
 * 只读：后端按「原渠道 → 哪条别的渠道能服务同一个模型」算好目标，
 * 再给出一份 3~5 条的拉黑理由草稿。前端把它塞进弹框，管理员改完再提交。
 */
export interface IntelligenceCheckRedoPlan {
  run_id: number
  from_account_id: number
  from_account_name: string
  from_platform: string
  to_account_id: number
  to_account_name: string
  to_platform: string
  /** 原稿用的模型。 */
  source_model_id: string
  /** 换渠道后实际要请求的模型（这个平台上换渠道通常连带换模型）。 */
  target_model_id: string
  /** 是否真的换了渠道。 */
  channel_switched: boolean
  reasoning_effort: string
  /** 3~5 条理由草稿，一条一句。 */
  reasons: string[]
  /**
   * 可选的拉黑原因（六句，顺序固定）。
   * 2026-12-22 主人：「拉黑原因不是说让我自己选吗」—— 弹框按这个摆按钮让管理员自己挑。
   */
  reason_options: string[]
  /** 按这次情况推荐的那句（弹框默认选中它）。 */
  suggested_reason: string
  /** 上面那些理由拼好的整段文本（换行分隔），直接放进输入框。 */
  reason_text: string
  /** 这一份稿子将被重做成第几轮（1 = 第一次重做）。 */
  next_redo_round: number
}

/** 重做接口的返回：新建的 queued 记录 + 这次实际用的计划。 */
export interface IntelligenceCheckRedoResult {
  run: IntelligenceCheckRun
  plan: IntelligenceCheckRedoPlan
}

/**
 * 取「重做」计划（只读，不发上游请求、不写库）。
 * @param runId - 被重做的那一次跑测
 */
export async function getRedoPlan(runId: number): Promise<IntelligenceCheckRedoPlan> {
  const { data } = await apiClient.get<IntelligenceCheckRedoPlan>(
    `/admin/intelligence-check/runs/${runId}/redo-plan`
  )
  return data
}

/**
 * 换一条渠道重做（提交后立刻返回 queued 记录，跑测在后台执行）。
 *
 * 后端**不会**替管理员向 A6 提交拉黑：这份理由只落库 + 回传给前端带走。
 * @param runId - 被重做的那一次跑测
 * @param reason - 管理员确认/改过的理由原文（空串允许）
 */
export async function redoRun(runId: number, reason: string): Promise<IntelligenceCheckRedoResult> {
  const { data } = await apiClient.post<IntelligenceCheckRedoResult>(
    `/admin/intelligence-check/runs/${runId}/redo`,
    { reason }
  )
  return data
}

export const intelligenceCheckAPI = {
  previewPayload,
  listRuns,
  getRun,
  getArtifact,
  createRun,
  reviewRun,
  getRedoPlan,
  redoRun
}

export default intelligenceCheckAPI


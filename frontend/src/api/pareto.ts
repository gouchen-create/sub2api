/**
 * 性价比曲线的 AA 指数快照接口。
 *
 * - 快照：GET /model-plaza/pareto-index（与模型广场同一套鉴权，backend 模式下要求登录）
 * - 配置：GET/PUT /admin/pareto（只有管理员）
 * - 手动同步：POST /admin/pareto/sync
 */

import { apiClient } from './client'
import type { ParetoIndexSnapshot } from '@/lib/pareto/types'

export interface ParetoIndexSettings {
  has_api_key: boolean
  api_key_hint: string
  synced_at: string | null
  next_sync_at: string | null
  last_error: string
  family_count: number
  level_count: number
  fetched_at: string | null
}

export interface ParetoIndexSyncResult {
  family_count: number
  level_count: number
  fetched_at: string
}

/** 读取 AA 数据源配置与同步状态。 */
export async function getParetoIndexSettings(): Promise<ParetoIndexSettings> {
  const { data } = await apiClient.get<ParetoIndexSettings>('/admin/pareto')
  return data
}

/** 保存 AA API Key；传空字符串表示清除。 */
export async function saveParetoIndexKey(apiKey: string): Promise<ParetoIndexSettings> {
  const { data } = await apiClient.put<ParetoIndexSettings>('/admin/pareto', { api_key: apiKey })
  return data
}

/** 立即同步一次。 */
export async function syncParetoIndex(): Promise<ParetoIndexSyncResult> {
  const { data } = await apiClient.post<ParetoIndexSyncResult>('/admin/pareto/sync', {})
  return data
}

/** 读取后台同步下来的快照；没同步过时返回 null（页面回落到随代码发布的静态快照）。 */
export async function getParetoIndexSnapshot(): Promise<ParetoIndexSnapshot | null> {
  const { data } = await apiClient.get<ParetoIndexSnapshot | null>('/model-plaza/pareto-index')
  return data ?? null
}

export const paretoAPI = {
  getParetoIndexSettings,
  saveParetoIndexKey,
  syncParetoIndex,
  getParetoIndexSnapshot
}

export default paretoAPI

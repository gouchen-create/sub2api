/**
 * 模型体检：指纹检测 + 基础体检。
 *
 * 两个接口都用调用者自己提交的 sk- 密钥、打到本平台网关，
 * 费用按正常用量从该用户余额扣除。
 */

import { apiClient } from './client'

export interface ModelDoctorInfo {
  bank_built_at: string
}

export interface ModelDoctorSample {
  challenge_id: string
  expected_count: number
  numbers: number
  latency_ms: number
  total_tokens: number
  error: string
  preview: string
}

export interface ModelDoctorCandidate {
  model: string
  display_name: string
  family: string
  family_name: string
  score: number
  probability: number | null
}

export interface ModelDoctorFingerprintResult {
  decision: string
  prediction: string
  prediction_name: string
  family_prediction: string
  family_prediction_name: string
  probability: number | null
  probability_status: string
  bank_built_at: string
  samples: ModelDoctorSample[]
  candidates: ModelDoctorCandidate[]
}

export interface ModelDoctorCheckItem {
  key: string
  title: string
  status: 'pass' | 'warn' | 'fail'
  detail: string
}

export interface ModelDoctorBasicResult {
  model: string
  items: ModelDoctorCheckItem[]
  passed: number
  warning: number
  failed: number
}

export interface ModelDoctorRun {
  id: number
  user_id: number
  username: string
  model: string
  decision: string
  prediction: string
  prediction_name: string
  family: string
  family_name: string
  probability: number | null
  bank_built_at: string
  total_tokens: number
  latency_ms: number
  created_at: string
}

export interface ModelDoctorTask {
  id: number
  name: string
  model: string
  interval_hours: number
  api_key_id: number
  owner_user_id: number
  enabled: boolean
  last_run_at: string | null
  last_error: string
  created_at: string
  updated_at: string
}

export async function getModelDoctorHistory(params?: { model?: string; limit?: number }): Promise<ModelDoctorRun[]> {
  const { data } = await apiClient.get<ModelDoctorRun[]>('/model-doctor/history', { params })
  return data
}

export async function listModelDoctorTasks(): Promise<ModelDoctorTask[]> {
  const { data } = await apiClient.get<ModelDoctorTask[]>('/admin/model-doctor/tasks')
  return data
}

export async function createModelDoctorTask(payload: {
  name: string
  model: string
  interval_hours: number
  api_key_id: number
  enabled?: boolean
}): Promise<ModelDoctorTask> {
  const { data } = await apiClient.post<ModelDoctorTask>('/admin/model-doctor/tasks', payload)
  return data
}

export async function updateModelDoctorTask(
  id: number,
  payload: { name?: string; model?: string; interval_hours?: number; api_key_id?: number; enabled?: boolean }
): Promise<ModelDoctorTask> {
  const { data } = await apiClient.put<ModelDoctorTask>(`/admin/model-doctor/tasks/${id}`, payload)
  return data
}

export async function deleteModelDoctorTask(id: number): Promise<void> {
  await apiClient.delete(`/admin/model-doctor/tasks/${id}`)
}

export async function runModelDoctorTask(id: number): Promise<ModelDoctorFingerprintResult> {
  const { data } = await apiClient.post<ModelDoctorFingerprintResult>(`/admin/model-doctor/tasks/${id}/run`, {})
  return data
}

export async function getModelDoctorInfo(): Promise<ModelDoctorInfo> {
  const { data } = await apiClient.get<ModelDoctorInfo>('/model-doctor/info')
  return data
}

export async function runFingerprint(model: string, apiKey: string, apiKeyId?: number): Promise<ModelDoctorFingerprintResult> {
  const { data } = await apiClient.post<ModelDoctorFingerprintResult>('/model-doctor/fingerprint', {
    model,
    api_key: apiKey,
    api_key_id: apiKeyId ?? 0
  })
  return data
}

export async function runBasicCheck(model: string, apiKey: string): Promise<ModelDoctorBasicResult> {
  const { data } = await apiClient.post<ModelDoctorBasicResult>('/model-doctor/basic', {
    model,
    api_key: apiKey
  })
  return data
}

export const modelDoctorAPI = {
  getModelDoctorInfo,
  runFingerprint,
  runBasicCheck,
  getModelDoctorHistory,
  listModelDoctorTasks,
  createModelDoctorTask,
  updateModelDoctorTask,
  deleteModelDoctorTask,
  runModelDoctorTask
}
export default modelDoctorAPI

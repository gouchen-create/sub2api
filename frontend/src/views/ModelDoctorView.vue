<template>
  <AppLayout>
    <AppPage class="space-y-4">
      <PageHeader :title="t('modelDoctor.title')" :description="t('modelDoctor.subtitle')">
        <template #actions>
          <span v-if="bankBuiltAt" class="text-[11px] text-[var(--text-muted)]">
            {{ t('modelDoctor.fingerprint.bank', { time: bankBuiltAt }) }}
          </span>
        </template>
      </PageHeader>

      <AppCard class="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <div>
          <label class="text-xs font-medium text-gray-700 dark:text-dark-200">{{ t('modelDoctor.model') }}</label>
          <select v-model="model" class="input mt-1 w-full">
            <option value="">{{ t('modelDoctor.modelPlaceholder') }}</option>
            <option v-for="name in models" :key="name" :value="name">{{ name }}</option>
          </select>
        </div>
        <div>
          <label class="text-xs font-medium text-gray-700 dark:text-dark-200">{{ t('modelDoctor.apiKey') }}</label>
          <div v-if="apiKeys.length" class="mt-1 flex items-center gap-2">
            <select v-model="selectedKeyId" class="input w-full">
              <option v-for="item in apiKeys" :key="item.id" :value="item.id">
                {{ item.name }} · {{ maskKey(item.key) }}
              </option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm shrink-0" @click="loadApiKeys" :disabled="loadingKeys">
              {{ loadingKeys ? '…' : '↻' }}
            </button>
          </div>
          <div v-else class="mt-1 flex items-center gap-2">
            <p class="flex-1 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-[11px] text-gray-500 dark:border-dark-600 dark:text-dark-400">
              {{ t('modelDoctor.noKey') }}
            </p>
            <RouterLink to="/keys" class="btn btn-primary btn-sm shrink-0">{{ t('modelDoctor.createKey') }}</RouterLink>
          </div>
        </div>
        <div class="flex items-center gap-2 pb-0.5">
          <RouterLink v-if="apiKeys.length" to="/keys" class="text-[11px] text-primary-600 hover:underline dark:text-primary-400">
            {{ t('modelDoctor.manageKey') }}
          </RouterLink>
        </div>
      </AppCard>
      <p class="-mt-3 text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.apiKeyHint') }}</p>

      <div class="inline-flex max-w-full flex-wrap gap-1 rounded-full border border-gray-200 p-0.5 text-xs dark:border-dark-700">
        <button
          v-for="tab in tabs"
          :key="tab.value"
          type="button"
          class="rounded-full px-4 py-1.5 transition-colors"
          :class="activeTab === tab.value ? 'bg-primary-600 text-white' : 'text-gray-500 hover:text-gray-900 dark:text-dark-400 dark:hover:text-white'"
          @click="activeTab = tab.value"
        >{{ tab.label }}</button>
      </div>

      <p v-if="errorMessage" class="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-600 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
        {{ t('modelDoctor.error', { message: errorMessage }) }}
      </p>

      <!-- 指纹检测 -->
      <section v-show="activeTab === 'fingerprint'" class="space-y-4">
        <AppCard>
          <template #actions>
            <AppButton :disabled="!canRun" :loading="fingerprinting" @click="startFingerprint">
              {{ fingerprinting ? t('modelDoctor.fingerprint.running') : t('modelDoctor.fingerprint.run') }}
            </AppButton>
          </template>
          <p class="max-w-3xl text-xs text-[var(--text-muted)]">{{ t('modelDoctor.fingerprint.desc') }}</p>

          <div v-if="fingerprint" class="mt-4 space-y-4">
            <div class="grid gap-3 sm:grid-cols-3">
              <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
                <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('modelDoctor.fingerprint.decision') }}</p>
                <p class="mt-0.5 text-sm font-semibold text-gray-900 dark:text-white">{{ decisionLabel }}</p>
              </div>
              <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
                <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('modelDoctor.fingerprint.predictionLabel') }}</p>
                <p class="mt-0.5 text-sm font-semibold text-gray-900 dark:text-white">{{ fingerprint.prediction_name || fingerprint.prediction || '-' }}</p>
                <p class="text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.fingerprint.family', { family: fingerprint.family_prediction_name || fingerprint.family_prediction || '-' }) }}</p>
              </div>
              <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
                <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('modelDoctor.fingerprint.probabilityLabel') }}</p>
                <p class="mt-0.5 text-sm font-semibold text-gray-900 dark:text-white">{{ probabilityText }}%</p>
                <p class="text-[11px] text-gray-500 dark:text-dark-400">{{ fingerprint.probability_status || '-' }}</p>
              </div>
            </div>

            <div v-if="fingerprint.candidates.length" class="overflow-x-auto">
              <p class="mb-1.5 text-xs font-medium text-gray-700 dark:text-dark-200">{{ t('modelDoctor.fingerprint.candidates') }}</p>
              <table class="w-full text-xs">
                <thead class="text-[11px] text-gray-400 dark:text-dark-500">
                  <tr>
                    <th class="py-1 text-left font-normal">{{ t('modelDoctor.fingerprint.colModel') }}</th>
                    <th class="py-1 text-left font-normal">{{ t('modelDoctor.fingerprint.colFamily') }}</th>
                    <th class="py-1 text-right font-normal">{{ t('modelDoctor.fingerprint.colScore') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="item in fingerprint.candidates" :key="item.model" class="border-t border-gray-100 dark:border-dark-800">
                    <td class="py-1.5 text-gray-900 dark:text-white">{{ item.display_name || item.model }}</td>
                    <td class="py-1.5 text-gray-500 dark:text-dark-400">{{ item.family_name || item.family }}</td>
                    <td class="py-1.5 text-right tabular-nums text-gray-700 dark:text-dark-300">{{ item.score.toFixed(3) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="overflow-x-auto">
              <p class="mb-1.5 text-xs font-medium text-gray-700 dark:text-dark-200">{{ t('modelDoctor.fingerprint.samples') }}</p>
              <table class="w-full text-xs">
                <thead class="text-[11px] text-gray-400 dark:text-dark-500">
                  <tr>
                    <th class="py-1 text-left font-normal">{{ t('modelDoctor.fingerprint.colChallenge') }}</th>
                    <th class="py-1 text-right font-normal">{{ t('modelDoctor.fingerprint.colNumbers') }}</th>
                    <th class="py-1 text-right font-normal">{{ t('modelDoctor.fingerprint.colLatency') }}</th>
                    <th class="py-1 text-right font-normal">{{ t('modelDoctor.fingerprint.colTokens') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="sample in fingerprint.samples" :key="sample.challenge_id" class="border-t border-gray-100 dark:border-dark-800">
                    <td class="py-1.5 text-gray-700 dark:text-dark-300">
                      {{ sample.challenge_id }}
                      <span v-if="sample.error" class="ml-1 text-red-500">{{ t('modelDoctor.fingerprint.sampleError') }}</span>
                    </td>
                    <td class="py-1.5 text-right tabular-nums">{{ sample.numbers }}/{{ sample.expected_count }}</td>
                    <td class="py-1.5 text-right tabular-nums">{{ sample.latency_ms }} ms</td>
                    <td class="py-1.5 text-right tabular-nums">{{ sample.total_tokens }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-else class="mt-5 grid gap-3 sm:grid-cols-3">
            <div v-for="step in fingerprintSteps" :key="step.title" class="rounded-lg border border-gray-200 px-3 py-2.5 dark:border-dark-700">
              <p class="text-xs font-medium text-gray-900 dark:text-white">{{ step.title }}</p>
              <p class="mt-1 text-[11px] leading-relaxed text-gray-500 dark:text-dark-400">{{ step.desc }}</p>
            </div>
          </div>
        </AppCard>
      </section>

      <!-- 基础体检 -->
      <section v-show="activeTab === 'basic'" class="space-y-4">
        <div class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="max-w-3xl text-xs text-gray-500 dark:text-dark-400">{{ t('modelDoctor.basic.desc') }}</p>
            <button type="button" class="btn btn-primary btn-sm" :disabled="checking || !canRun" @click="startBasic">
              {{ checking ? t('modelDoctor.basic.running') : t('modelDoctor.basic.run') }}
            </button>
          </div>

          <p v-if="basic" class="mt-4 text-xs text-gray-500 dark:text-dark-400">
            {{ t('modelDoctor.basic.summary', { passed: basic.passed, warning: basic.warning, failed: basic.failed }) }}
          </p>
          <ul class="mt-2 divide-y divide-gray-100 dark:divide-dark-800">
            <li v-for="(check, index) in basicRows" :key="check.key" class="flex flex-wrap items-start gap-3 py-2.5 text-xs">
              <span class="w-5 shrink-0 tabular-nums text-gray-400 dark:text-dark-500">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="w-28 shrink-0 font-medium text-gray-900 dark:text-white">{{ check.title }}</span>
              <span class="min-w-0 flex-1 break-words text-gray-500 dark:text-dark-400">{{ check.detail }}</span>
              <span
                class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
                :class="check.status === 'pass'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : check.status === 'warn'
                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                    : check.status === 'fail'
                      ? 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300'
                      : 'bg-gray-100 text-gray-500 dark:bg-dark-800 dark:text-dark-400'"
              >{{ statusLabel(check.status) }}</span>
            </li>
          </ul>
        </div>
      </section>
      <!-- 历史记录（所有人可见） -->
      <section v-show="activeTab === 'history'" class="space-y-4">
        <div class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs text-gray-500 dark:text-dark-400">{{ t('modelDoctor.history.desc') }}</p>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="historyLoading" @click="loadHistory">
              {{ historyLoading ? '…' : t('modelDoctor.history.refresh') }}
            </button>
          </div>

          <div class="mt-3 h-56">
            <Line :data="historyChart" :options="historyChartOptions" />
          </div>

          <div v-if="history.length" class="mt-4 overflow-x-auto">
            <table class="w-full text-xs">
              <thead class="text-[11px] text-gray-400 dark:text-dark-500">
                <tr>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.history.colTime') }}</th>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.history.colModel') }}</th>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.history.colDecision') }}</th>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.history.colPrediction') }}</th>
                  <th class="py-1 text-right font-normal">{{ t('modelDoctor.history.colProbability') }}</th>
                  <th class="py-1 pl-4 text-left font-normal">{{ t('modelDoctor.history.colRunner') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in history" :key="item.id" class="border-t border-gray-100 dark:border-dark-800">
                  <td class="py-1.5 whitespace-nowrap text-gray-500 dark:text-dark-400">{{ new Date(item.created_at).toLocaleString() }}</td>
                  <td class="py-1.5 text-gray-900 dark:text-white">{{ item.model }}</td>
                  <td class="py-1.5">{{ decisionText(item.decision) }}</td>
                  <td class="py-1.5 text-gray-700 dark:text-dark-300">{{ item.prediction_name || item.prediction || '-' }}</td>
                  <td class="py-1.5 pr-4 text-right tabular-nums">{{ item.probability === null ? '-' : (item.probability * 100).toFixed(1) + '%' }}</td>
                  <td class="py-1.5 pl-4 text-gray-500 dark:text-dark-400">{{ item.username || '#' + item.user_id }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="mt-6 text-center text-xs text-gray-400 dark:text-dark-500">{{ t('modelDoctor.history.empty') }}</p>
        </div>
      </section>

      <!-- 自动任务（仅管理员） -->
      <section v-show="activeTab === 'tasks' && auth.isAdmin" class="space-y-4">
        <div class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
          <p class="text-xs text-gray-500 dark:text-dark-400">{{ t('modelDoctor.tasks.desc') }}</p>

          <div class="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_120px_auto] sm:items-end">
            <div>
              <label class="text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.tasks.name') }}</label>
              <input v-model="taskForm.name" class="input mt-1 w-full" :placeholder="t('modelDoctor.tasks.namePlaceholder')" />
            </div>
            <div>
              <label class="text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.model') }}</label>
              <select v-model="taskForm.model" class="input mt-1 w-full">
                <option value="">{{ t('modelDoctor.modelPlaceholder') }}</option>
                <option v-for="name in models" :key="name" :value="name">{{ name }}</option>
              </select>
            </div>
            <div>
              <label class="text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.tasks.interval') }}</label>
              <input v-model.number="taskForm.interval_hours" type="number" min="1" max="720" class="input mt-1 w-full" />
            </div>
            <button type="button" class="btn btn-primary btn-sm" @click="submitTask">{{ t('modelDoctor.tasks.create') }}</button>
          </div>
          <p v-if="taskMessage" class="mt-2 text-[11px] text-gray-500 dark:text-dark-400">{{ taskMessage }}</p>

          <div v-if="tasks.length" class="mt-4 overflow-x-auto">
            <table class="w-full text-xs">
              <thead class="text-[11px] text-gray-400 dark:text-dark-500">
                <tr>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.tasks.colName') }}</th>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.tasks.colModel') }}</th>
                  <th class="py-1 pr-6 text-right font-normal">{{ t('modelDoctor.tasks.colInterval') }}</th>
                  <th class="py-1 text-left font-normal">{{ t('modelDoctor.tasks.colLastRun') }}</th>
                  <th class="py-1 pl-6 text-left font-normal">{{ t('modelDoctor.tasks.colStatus') }}</th>
                  <th class="py-1 text-right font-normal">{{ t('modelDoctor.tasks.colActions') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="task in tasks" :key="task.id" class="border-t border-gray-100 dark:border-dark-800">
                  <td class="py-1.5 text-gray-900 dark:text-white">{{ task.name }}</td>
                  <td class="py-1.5">{{ task.model }}</td>
                  <td class="py-1.5 pr-6 text-right tabular-nums">{{ task.interval_hours }}h</td>
                  <td class="py-1.5 text-gray-500 dark:text-dark-400">
                    {{ task.last_run_at ? new Date(task.last_run_at).toLocaleString() : '-' }}
                  </td>
                  <td class="py-1.5 pl-6">
                    <span v-if="task.last_error" class="text-red-500">{{ task.last_error }}</span>
                    <span v-else :class="task.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-400'">
                      {{ task.enabled ? t('modelDoctor.tasks.enabled') : t('modelDoctor.tasks.disabled') }}
                    </span>
                  </td>
                  <td class="py-1.5 text-right whitespace-nowrap">
                    <button type="button" class="text-primary-600 hover:underline dark:text-primary-400" :disabled="taskBusyId === task.id" @click="runTaskNow(task)">
                      {{ t('modelDoctor.tasks.runNow') }}
                    </button>
                    <button type="button" class="ml-3 text-gray-500 hover:underline" :disabled="taskBusyId === task.id" @click="toggleTask(task)">
                      {{ task.enabled ? t('modelDoctor.tasks.disable') : t('modelDoctor.tasks.enable') }}
                    </button>
                    <button type="button" class="ml-3 text-red-500 hover:underline" :disabled="taskBusyId === task.id" @click="removeTask(task)">
                      {{ t('modelDoctor.tasks.remove') }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="mt-6 text-center text-xs text-gray-400 dark:text-dark-500">{{ t('modelDoctor.tasks.empty') }}</p>
        </div>
      </section>
    </AppPage>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLayout from '@/components/layout/AppLayout.vue'
import AppPage from '@/components/ui/AppPage.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppButton from '@/components/ui/AppButton.vue'
import { getModelPlaza } from '@/api/modelPlaza'
import { list as listApiKeys } from '@/api/keys'
import type { ApiKey } from '@/types'
import {
  createModelDoctorTask,
  deleteModelDoctorTask,
  getModelDoctorHistory,
  getModelDoctorInfo,
  listModelDoctorTasks,
  runBasicCheck,
  runFingerprint,
  runModelDoctorTask,
  updateModelDoctorTask,
  type ModelDoctorBasicResult,
  type ModelDoctorFingerprintResult,
  type ModelDoctorRun,
  type ModelDoctorTask
} from '@/api/modelDoctor'
import { useAuthStore } from '@/stores/auth'
import { Line } from 'vue-chartjs'
import { CategoryScale, Chart, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip } from 'chart.js'

// vue-chartjs 的 <Line> 不会自动注册 scale/element，这里显式注册一次。
Chart.register(CategoryScale, LinearScale, LineElement, PointElement, Filler, Tooltip, Legend)

const { t } = useI18n()

const auth = useAuthStore()
const activeTab = ref<'fingerprint' | 'basic' | 'history' | 'tasks'>('fingerprint')
const history = ref<ModelDoctorRun[]>([])
const historyLoading = ref(false)
const tasks = ref<ModelDoctorTask[]>([])
const tasksLoading = ref(false)
const taskBusyId = ref<number | null>(null)
const taskForm = ref({ name: '', model: '', interval_hours: 24, api_key_id: 0 })
const taskMessage = ref('')
const models = ref<string[]>([])
const model = ref('')
const apiKeys = ref<ApiKey[]>([])
const selectedKeyId = ref<number | null>(null)
const loadingKeys = ref(false)
const loadingModels = ref(false)
const fingerprinting = ref(false)
const checking = ref(false)
const errorMessage = ref('')
const bankBuiltAt = ref('')
const fingerprint = ref<ModelDoctorFingerprintResult | null>(null)
const basic = ref<ModelDoctorBasicResult | null>(null)

type DoctorTab = 'fingerprint' | 'basic' | 'history' | 'tasks'

const tabs = computed<Array<{ value: DoctorTab; label: string }>>(() => {
  const list: Array<{ value: DoctorTab; label: string }> = [
    { value: 'fingerprint', label: t('modelDoctor.tabs.fingerprint') },
    { value: 'basic', label: t('modelDoctor.tabs.basic') },
    { value: 'history', label: t('modelDoctor.tabs.history') }
  ]
  if (auth.isAdmin) {
    list.push({ value: 'tasks', label: t('modelDoctor.tabs.tasks') })
  }
  return list
})

// 趋势图：同一模型历次检测的置信度，按时间升序
const historyChart = computed(() => {
  const currentModel = model.value
  const filtered = history.value.filter((item) => !currentModel || item.model === currentModel)
  // 当前选中的模型还没有记录时，先画全部历史，避免出现一张空白图
  const rows = (filtered.length > 0 ? filtered : history.value)
    .slice()
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
  return {
    labels: rows.map((item) => new Date(item.created_at).toLocaleString()),
    datasets: [
      {
        label: t('modelDoctor.history.trendLabel'),
        data: rows.map((item) => (item.probability === null ? null : Number((item.probability * 100).toFixed(1)))),
        borderColor: '#3875f6',
        backgroundColor: 'rgba(56,117,246,0.15)',
        fill: true,
        tension: 0.3,
        pointRadius: 3
      }
    ]
  }
})

const historyChartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  animation: false as const,
  plugins: { legend: { display: false } },
  scales: {
    y: { min: 0, max: 100, ticks: { callback: (value: string | number) => value + '%' } }
  }
}

const selectedKey = computed(() => apiKeys.value.find((item) => item.id === selectedKeyId.value) ?? null)
const canRun = computed(
  () => Boolean(model.value) && Boolean(selectedKey.value?.key) && !fingerprinting.value && !checking.value
)

// 九项检查的固定顺序：没跑之前也列出来，右侧显示「未测」
const checkOrder = [
  'protocol',
  'structure',
  'echo',
  'headers',
  'stream',
  'output_control',
  'memory',
  'system',
  'tool'
] as const

const fingerprintSteps = computed(() => [
  { title: t('modelDoctor.fingerprint.step1Title'), desc: t('modelDoctor.fingerprint.step1Desc') },
  { title: t('modelDoctor.fingerprint.step2Title'), desc: t('modelDoctor.fingerprint.step2Desc') },
  { title: t('modelDoctor.fingerprint.step3Title'), desc: t('modelDoctor.fingerprint.step3Desc') }
])

const basicRows = computed(() => {
  const byKey = new Map((basic.value?.items ?? []).map((item) => [item.key, item]))
  return checkOrder.map((key) => {
    const found = byKey.get(key)
    return {
      key,
      title: t(`modelDoctor.basic.items.${key}`),
      detail: found?.detail ?? '',
      status: found?.status ?? 'idle'
    }
  })
})

function decisionText(decision: string): string {
  if (decision === 'scored') return t('modelDoctor.fingerprint.decisionScored')
  if (decision === 'partial') return t('modelDoctor.fingerprint.decisionPartial')
  if (decision === 'not_model') return t('modelDoctor.fingerprint.decisionNotModel')
  if (decision === 'unscorable') return t('modelDoctor.fingerprint.decisionUnscorable')
  return decision || '-'
}

function statusLabel(status: string): string {
  if (status === 'pass') return t('modelDoctor.basic.statusPass')
  if (status === 'warn') return t('modelDoctor.basic.statusWarn')
  if (status === 'fail') return t('modelDoctor.basic.statusFail')
  return t('modelDoctor.basic.notRun')
}

function maskKey(value: string): string {
  if (!value) return ''
  return value.length <= 10 ? '••••' : value.slice(0, 5) + '••••' + value.slice(-4)
}

async function loadApiKeys() {
  loadingKeys.value = true
  try {
    const page = await listApiKeys(1, 100, { status: 'active' })
    apiKeys.value = page.items ?? []
    if (!selectedKeyId.value && apiKeys.value.length > 0) selectedKeyId.value = apiKeys.value[0]!.id
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    loadingKeys.value = false
  }
}

const probabilityText = computed(() => {
  const value = fingerprint.value?.probability
  if (value === null || value === undefined) return '-'
  return (value * 100).toFixed(1)
})

const decisionLabel = computed(() => {
  const decision = fingerprint.value?.decision
  if (decision === 'scored') return t('modelDoctor.fingerprint.decisionScored')
  if (decision === 'partial') return t('modelDoctor.fingerprint.decisionPartial')
  if (decision === 'not_model') return t('modelDoctor.fingerprint.decisionNotModel')
  if (decision === 'unscorable') return t('modelDoctor.fingerprint.decisionUnscorable')
  return decision || '-'
})

async function loadModels() {
  loadingModels.value = true
  try {
    const plaza = await getModelPlaza()
    const names = new Set<string>()
    for (const group of plaza.groups ?? []) {
      for (const item of group.models ?? []) names.add(item.name)
    }
    models.value = [...names].sort()
    if (!model.value && models.value.length > 0) model.value = models.value[0]!
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    loadingModels.value = false
  }
}

async function startFingerprint() {
  fingerprinting.value = true
  errorMessage.value = ''
  try {
    fingerprint.value = await runFingerprint(model.value, selectedKey.value?.key ?? '', selectedKey.value?.id)
    await loadHistory()
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    fingerprinting.value = false
  }
}

async function startBasic() {
  checking.value = true
  errorMessage.value = ''
  try {
    basic.value = await runBasicCheck(model.value, selectedKey.value?.key ?? '')
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    checking.value = false
  }
}

async function loadHistory() {
  historyLoading.value = true
  try {
    history.value = await getModelDoctorHistory({ model: model.value || undefined, limit: 100 })
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    historyLoading.value = false
  }
}

async function loadTasks() {
  if (!auth.isAdmin) return
  tasksLoading.value = true
  try {
    tasks.value = await listModelDoctorTasks()
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    tasksLoading.value = false
  }
}

async function submitTask() {
  taskMessage.value = ''
  try {
    await createModelDoctorTask({
      name: taskForm.value.name || taskForm.value.model,
      model: taskForm.value.model || model.value,
      interval_hours: taskForm.value.interval_hours,
      api_key_id: taskForm.value.api_key_id || selectedKey.value?.id || 0,
      enabled: true
    })
    taskForm.value = { name: '', model: '', interval_hours: 24, api_key_id: 0 }
    await loadTasks()
    taskMessage.value = t('modelDoctor.tasks.created')
  } catch (error) {
    taskMessage.value = String((error as Error)?.message || error)
  }
}

async function toggleTask(task: ModelDoctorTask) {
  taskBusyId.value = task.id
  try {
    await updateModelDoctorTask(task.id, { enabled: !task.enabled })
    await loadTasks()
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    taskBusyId.value = null
  }
}

async function runTaskNow(task: ModelDoctorTask) {
  taskBusyId.value = task.id
  try {
    await runModelDoctorTask(task.id)
    await Promise.all([loadTasks(), loadHistory()])
    fingerprint.value = null
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    taskBusyId.value = null
  }
}

async function removeTask(task: ModelDoctorTask) {
  taskBusyId.value = task.id
  try {
    await deleteModelDoctorTask(task.id)
    await loadTasks()
  } catch (error) {
    errorMessage.value = String((error as Error)?.message || error)
  } finally {
    taskBusyId.value = null
  }
}

onMounted(async () => {
  await Promise.all([loadModels(), loadApiKeys(), loadHistory(), loadTasks()])
  try {
    const info = await getModelDoctorInfo()
    bankBuiltAt.value = info.bank_built_at ? new Date(info.bank_built_at).toLocaleDateString() : ''
  } catch {
    bankBuiltAt.value = ''
  }
})
</script>
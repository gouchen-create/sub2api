<template>
  <AppLayout>
    <div class="space-y-5">
      <header class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p class="text-xs text-gray-500 dark:text-dark-400">{{ t('modelDoctor.subtitle') }}</p>
        </div>
        <p v-if="bankBuiltAt" class="text-[11px] text-gray-400 dark:text-dark-500">
          {{ t('modelDoctor.fingerprint.bank', { time: bankBuiltAt }) }}
        </p>
      </header>

      <div class="grid gap-3 rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900 md:grid-cols-[1fr_1fr_auto] md:items-end">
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
      </div>
      <p class="-mt-3 text-[11px] text-gray-500 dark:text-dark-400">{{ t('modelDoctor.apiKeyHint') }}</p>

      <div class="inline-flex rounded-full border border-gray-200 p-0.5 text-xs dark:border-dark-700">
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
        <div class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="max-w-3xl text-xs text-gray-500 dark:text-dark-400">{{ t('modelDoctor.fingerprint.desc') }}</p>
            <button type="button" class="btn btn-primary btn-sm" :disabled="fingerprinting || !canRun" @click="startFingerprint">
              {{ fingerprinting ? t('modelDoctor.fingerprint.running') : t('modelDoctor.fingerprint.run') }}
            </button>
          </div>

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

            <div v-if="fingerprint.candidates.length">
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

            <div>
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
        </div>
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
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLayout from '@/components/layout/AppLayout.vue'
import { getModelPlaza } from '@/api/modelPlaza'
import { list as listApiKeys } from '@/api/keys'
import type { ApiKey } from '@/types'
import {
  getModelDoctorInfo,
  runBasicCheck,
  runFingerprint,
  type ModelDoctorBasicResult,
  type ModelDoctorFingerprintResult
} from '@/api/modelDoctor'

const { t } = useI18n()

const activeTab = ref<'fingerprint' | 'basic'>('fingerprint')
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

const tabs = computed(() => [
  { value: 'fingerprint' as const, label: t('modelDoctor.tabs.fingerprint') },
  { value: 'basic' as const, label: t('modelDoctor.tabs.basic') }
])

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
    fingerprint.value = await runFingerprint(model.value, selectedKey.value?.key ?? '')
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

onMounted(async () => {
  await Promise.all([loadModels(), loadApiKeys()])
  try {
    const info = await getModelDoctorInfo()
    bankBuiltAt.value = info.bank_built_at ? new Date(info.bank_built_at).toLocaleDateString() : ''
  } catch {
    bankBuiltAt.value = ''
  }
})
</script>

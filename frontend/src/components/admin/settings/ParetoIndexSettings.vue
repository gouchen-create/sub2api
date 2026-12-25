<!--
  系统设置 → 性价比曲线：配置 AA（Artificial Analysis）API Key，
  显示上次/下次同步时间，并提供「立即同步」按钮。后台每周自动同步一次。
-->
<template>
  <div class="space-y-6">
    <div class="card p-5">
      <h3 class="text-sm font-semibold text-gray-900 dark:text-white">{{ t('admin.settings.pareto.title') }}</h3>
      <p class="mt-1 text-xs text-gray-500 dark:text-dark-400">{{ t('admin.settings.pareto.description') }}</p>

      <div class="mt-4 space-y-2">
        <label class="text-xs font-medium text-gray-700 dark:text-dark-200" for="pareto-aa-key">
          {{ t('admin.settings.pareto.apiKey') }}
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <input
            id="pareto-aa-key"
            v-model="apiKey"
            type="password"
            autocomplete="off"
            class="input w-full max-w-md"
            :placeholder="settings?.has_api_key ? settings.api_key_hint : t('admin.settings.pareto.apiKeyPlaceholder')"
          />
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="saveKey">
            {{ saving ? t('common.saving') : t('common.save') }}
          </button>
          <button
            v-if="settings?.has_api_key"
            type="button"
            class="btn btn-secondary btn-sm"
            :disabled="saving"
            @click="clearKey"
          >
            {{ t('admin.settings.pareto.clearKey') }}
          </button>
        </div>
        <p class="text-[11px] text-gray-500 dark:text-dark-400">{{ t('admin.settings.pareto.apiKeyHint') }}</p>
      </div>

      <div class="mt-5 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
          <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('admin.settings.pareto.lastSync') }}</p>
          <p class="mt-0.5 text-gray-900 dark:text-white">{{ formatTime(settings?.synced_at) }}</p>
        </div>
        <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
          <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('admin.settings.pareto.nextSync') }}</p>
          <p class="mt-0.5 text-gray-900 dark:text-white">{{ formatTime(settings?.next_sync_at) }}</p>
        </div>
        <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
          <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('admin.settings.pareto.coverage') }}</p>
          <p class="mt-0.5 text-gray-900 dark:text-white">
            {{ settings ? t('admin.settings.pareto.coverageValue', { models: settings.family_count, levels: settings.level_count }) : '-' }}
          </p>
        </div>
        <div class="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-700">
          <p class="text-[11px] text-gray-400 dark:text-dark-500">{{ t('admin.settings.pareto.status') }}</p>
          <p class="mt-0.5" :class="settings?.last_error ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-white'">
            {{ settings?.last_error ? settings.last_error : t('admin.settings.pareto.statusOk') }}
          </p>
        </div>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" class="btn btn-primary btn-sm" :disabled="syncing || !settings?.has_api_key" @click="syncNow">
          {{ syncing ? t('admin.settings.pareto.syncing') : t('admin.settings.pareto.syncNow') }}
        </button>
        <span v-if="message" class="text-[11px] text-gray-500 dark:text-dark-400">{{ message }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  getParetoIndexSettings,
  saveParetoIndexKey,
  syncParetoIndex,
  type ParetoIndexSettings
} from '@/api/pareto'

const { t } = useI18n()

const settings = ref<ParetoIndexSettings | null>(null)
const apiKey = ref('')
const saving = ref(false)
const syncing = ref(false)
const message = ref('')

function formatTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleString()
}

async function load() {
  try {
    settings.value = await getParetoIndexSettings()
  } catch (error) {
    message.value = String((error as Error)?.message || error)
  }
}

async function saveKey() {
  saving.value = true
  message.value = ''
  try {
    settings.value = await saveParetoIndexKey(apiKey.value.trim())
    apiKey.value = ''
    message.value = settings.value.has_api_key
      ? t('admin.settings.pareto.saved')
      : t('admin.settings.pareto.cleared')
  } catch (error) {
    message.value = String((error as Error)?.message || error)
  } finally {
    saving.value = false
  }
}

async function clearKey() {
  apiKey.value = ''
  await saveKey()
}

async function syncNow() {
  syncing.value = true
  message.value = ''
  try {
    const result = await syncParetoIndex()
    message.value = t('admin.settings.pareto.synced', { models: result.family_count, levels: result.level_count })
    await load()
  } catch (error) {
    message.value = String((error as Error)?.message || error)
    await load()
  } finally {
    syncing.value = false
  }
}

onMounted(load)
</script>

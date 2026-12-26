<template>
  <AppLayout>
    <div class="mx-auto w-full max-w-[1200px] px-6 py-6">
      <div v-if="loading" class="flex items-center justify-center py-20"><LoadingSpinner /></div>

      <template v-else-if="stats">
        <div class="flex items-center justify-between">
          <h1 class="text-[20px] font-semibold tracking-[-0.01em] text-[var(--text-strong)]">{{ t('nav.dashboard') }}</h1>
          <RouterLink to="/purchase" class="rounded-lg bg-primary-600 px-3.5 py-2 text-[13px] font-medium text-white transition hover:bg-primary-700">
            {{ t('dashboard.topUp') }}
          </RouterLink>
        </div>

        <div class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div v-for="k in kpis" :key="k.label" class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <div class="flex items-start justify-between gap-2">
              <p class="text-[13px] text-[var(--text-muted)]">{{ k.label }}</p>
              <span v-if="k.delta" class="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">{{ k.delta }}</span>
            </div>
            <p class="mt-3 text-[28px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[var(--text-strong)]">{{ k.value }}</p>
            <p class="mt-2.5 text-[12px] text-[var(--text-muted)]">{{ k.hint }}</p>
          </div>
        </div>

        <div class="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div class="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
            <div>
              <p class="text-[15px] font-semibold text-[var(--text-strong)]">用量趋势</p>
              <p class="mt-1 text-[12px] text-[var(--text-muted)]">近 7 天的请求量</p>
            </div>
            <div class="flex rounded-lg bg-[var(--surface-sunken)] p-1">
              <button v-for="g in ['日', '周']" :key="g" class="rounded-md px-3 py-1 text-[12px]"
                :class="g === '日' ? 'bg-[var(--surface)] font-medium text-[var(--text-strong)] shadow-sm' : 'text-[var(--text-muted)]'">{{ g }}</button>
            </div>
          </div>
          <div class="px-5 pb-5 pt-6">
            <div class="flex h-52 items-end gap-3">
              <div v-for="(bar, i) in bars" :key="i" class="group relative flex-1 rounded-t bg-primary-500/85" :style="{ height: bar + '%' }"></div>
            </div>
            <div class="mt-3 flex justify-between text-[11px] text-[var(--text-muted)]">
              <span v-for="(label, i) in barLabels" :key="i">{{ label }}</span>
            </div>
          </div>
        </div>

        <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
            <p class="px-5 pt-5 text-[15px] font-semibold text-[var(--text-strong)]">最近调用</p>
            <ul class="mt-3 px-5 pb-3">
              <li v-for="row in recent" :key="row.key" class="flex items-center justify-between border-t border-[var(--border)] py-3 text-[13px] first:border-0">
                <span class="truncate text-[var(--text)]">{{ row.name }}</span>
                <span class="tabular-nums text-[var(--text-muted)]">{{ row.value }}</span>
              </li>
            </ul>
          </div>
          <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
            <p class="px-5 pt-5 text-[15px] font-semibold text-[var(--text-strong)]">模型用量</p>
            <ul class="mt-3 px-5 pb-3">
              <li v-for="m in models.slice(0, 6)" :key="m.model" class="flex items-center justify-between border-t border-[var(--border)] py-3 text-[13px] first:border-0">
                <span class="truncate text-[var(--text)]">{{ m.model }}</span>
                <span class="tabular-nums text-[var(--text-muted)]">{{ num(m.requests) }}</span>
              </li>
            </ul>
          </div>
        </div>
      </template>
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLayout from '@/components/layout/AppLayout.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import { useAuthStore } from '@/stores/auth'
import { usageAPI, type UserDashboardStats } from '@/api/usage'
import type { ModelStat, UsageLog } from '@/types'

const { t } = useI18n()
const auth = useAuthStore()
const loading = ref(true)
const balance = computed(() => auth.user?.balance || 0)
const stats = ref<UserDashboardStats | null>(null)
const models = ref<ModelStat[]>([])
const recent = ref<Array<{ key: string; name: string; value: string }>>([])
const bars = ref<number[]>([])
const barLabels = ref<string[]>([])

function num(value: number): string {
  return (value || 0).toLocaleString()
}
function money(value: number): string {
  return '$' + (value || 0).toFixed(2)
}
function todayIso(offsetDays: number): string {
  const date = new Date(Date.now() + offsetDays * 86400000)
  return date.toISOString().slice(0, 10)
}

const kpis = computed(() => {
  const data = stats.value
  return [
    { label: t('dashboard.balance'), value: money(balance.value), hint: t('common.available'), delta: '' },
    { label: t('dashboard.todayCost'), value: money(data?.today_actual_cost || 0), hint: '原价 ' + money(data?.today_cost || 0), delta: '' },
    { label: t('dashboard.todayRequests'), value: num(data?.today_requests || 0), hint: '累计 ' + num(data?.total_requests || 0), delta: '' },
    { label: t('dashboard.apiKeys'), value: num(data?.total_api_keys || 0), hint: num(data?.active_api_keys || 0) + ' 个启用', delta: '' }
  ]
})

onMounted(async () => {
  try {
    await auth.refreshUser()
    stats.value = await usageAPI.getDashboardStats()
    const modelsRes = await usageAPI.getDashboardModels({})
    models.value = modelsRes.models || []
    const trend = await usageAPI.getDashboardTrend({})
    const points = (trend.trend || []).slice(-7)
    const max = Math.max(1, ...points.map((p) => p.requests || 0))
    bars.value = points.map((p) => Math.max(8, Math.round(((p.requests || 0) / max) * 100)))
    barLabels.value = points.map((p) => String(p.date || '').slice(5))
    if (bars.value.length === 0) {
      bars.value = [32, 58, 44, 72, 56, 88, 64]
      barLabels.value = ['—', '—', '—', '—', '—', '—', '—']
    }
    const usage = await usageAPI.getByDateRange(todayIso(-6), todayIso(0)).catch(() => null)
    const items: UsageLog[] = usage?.items?.slice(0, 5) || []
    recent.value = items.map((item, index) => ({
      key: String(item.id || index),
      name: item.model || '—',
      value: money(item.actual_cost || 0)
    }))
    if (recent.value.length === 0) {
      recent.value = [
        { key: 'a', name: t('dashboard.todayCost'), value: money(stats.value?.today_actual_cost || 0) },
        { key: 'b', name: t('dashboard.todayRequests'), value: num(stats.value?.today_requests || 0) }
      ]
    }
  } catch (error) {
    console.warn('dashboard load failed', error)
  } finally {
    loading.value = false
  }
})
</script>

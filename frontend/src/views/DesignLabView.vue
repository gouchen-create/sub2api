<template>
  <AppLayout>
    <div class="mx-auto w-full max-w-[1440px] px-4 py-4 sm:px-6">
      <div class="mb-4 flex items-center justify-between">
        <div>
          <h1 class="text-lg font-semibold text-[var(--text-strong)]">仪表盘设计对照 · {{ variantLabel }}</h1>
          <p class="text-xs text-[var(--text-muted)]">同一份数据，三种视觉方向。切换地址 /design-lab/a · /b · /c 对比。</p>
        </div>
        <div class="flex gap-1.5">
          <RouterLink v-for="v in ['a', 'b', 'c']" :key="v" :to="'/design-lab/' + v"
            class="rounded-lg border px-3 py-1.5 text-xs"
            :class="variant === v ? 'border-primary-600 bg-primary-600 text-white' : 'border-[var(--border)] text-[var(--text-muted)]'">
            {{ v.toUpperCase() }}
          </RouterLink>
        </div>
      </div>

      <div v-if="loading" class="py-20 text-center text-xs text-[var(--text-muted)]">加载中…</div>

      <!-- A：深色主视觉 + 数据优先 -->
      <div v-else-if="variant === 'a'" class="space-y-4">
        <section class="relative overflow-hidden rounded-2xl bg-[linear-gradient(135deg,#142B56_0%,#0A1A39_58%,#061127_100%)] p-7 text-white">
          <div class="pointer-events-none absolute -right-20 -top-28 h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(56,117,246,0.5),transparent_65%)]"></div>
          <div class="relative flex flex-wrap items-end justify-between gap-8">
            <div>
              <p class="text-xs text-white/55">账户余额</p>
              <p class="mt-1.5 text-[42px] font-semibold leading-none tracking-tight tabular-nums">{{ money(balance) }}</p>
              <p class="mt-2 text-[11px] text-white/45">今日已用 {{ money(stats.today_actual_cost) }} · 今日 {{ num(stats.today_requests) }} 次请求</p>
            </div>
            <div class="flex items-center gap-2">
              <span class="rounded-lg bg-white px-4 py-2 text-xs font-medium text-[#0A1A39]">充值</span>
              <span class="rounded-lg border border-white/25 px-4 py-2 text-xs text-white/85">API 密钥</span>
            </div>
          </div>
        </section>

        <section class="grid grid-cols-2 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] sm:grid-cols-4">
          <div v-for="(k, i) in kpis" :key="k.label" class="p-5" :class="i > 0 ? 'sm:border-l border-[var(--border)]' : ''">
            <p class="text-[11px] text-[var(--text-muted)]">{{ k.label }}</p>
            <p class="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-strong)]">{{ k.value }}</p>
            <p class="mt-1 text-[11px] text-[var(--text-muted)]">{{ k.hint }}</p>
          </div>
        </section>

        <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 lg:col-span-2">
            <p class="text-sm font-semibold text-[var(--text-strong)]">近 7 天用量</p>
            <div class="mt-3 flex h-40 items-end gap-2">
              <div v-for="(bar, i) in bars" :key="i" class="flex-1 rounded-t bg-primary-500/80" :style="{ height: bar + '%' }"></div>
            </div>
          </section>
          <section class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <p class="text-sm font-semibold text-[var(--text-strong)]">最近调用</p>
            <ul class="mt-3 space-y-2.5">
              <li v-for="m in models.slice(0, 4)" :key="m.model" class="flex items-center justify-between text-xs">
                <span class="truncate text-[var(--text)]">{{ m.model }}</span>
                <span class="tabular-nums text-[var(--text-muted)]">{{ num(m.requests) }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>

      <!-- B：全浅色极简 -->
      <div v-else-if="variant === 'b'" class="space-y-8">
        <section>
          <p class="text-xs text-[var(--text-muted)]">可用余额</p>
          <p class="mt-2 text-[40px] font-semibold leading-none tracking-tight tabular-nums text-[var(--text-strong)]">{{ money(balance) }}</p>
          <div class="mt-4 flex gap-6 text-xs text-[var(--text-muted)]">
            <span>今日 {{ money(stats.today_actual_cost) }}</span>
            <span>{{ num(stats.today_requests) }} 次请求</span>
            <span>{{ num(stats.total_requests) }} 次累计</span>
          </div>
        </section>

        <section class="grid gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] sm:grid-cols-4">
          <div v-for="k in kpis" :key="k.label" class="bg-[var(--surface)] px-5 py-4">
            <p class="text-[11px] uppercase tracking-wide text-[var(--text-muted)]">{{ k.label }}</p>
            <p class="mt-2 text-lg font-medium tabular-nums text-[var(--text-strong)]">{{ k.value }}</p>
          </div>
        </section>

        <section class="grid grid-cols-1 gap-8 lg:grid-cols-3">
          <div class="lg:col-span-2">
            <div class="flex h-44 items-end gap-1.5 border-b border-[var(--border)] pb-0">
              <div v-for="(bar, i) in bars" :key="i" class="flex-1 bg-primary-400/70" :style="{ height: bar + '%' }"></div>
            </div>
            <p class="mt-2 text-[11px] text-[var(--text-muted)]">近 7 天调用趋势</p>
          </div>
          <div>
            <p class="text-xs font-medium text-[var(--text-strong)]">模型用量</p>
            <ul class="mt-3 divide-y divide-[var(--border)]">
              <li v-for="m in models.slice(0, 5)" :key="m.model" class="flex items-center justify-between py-2 text-xs">
                <span class="truncate text-[var(--text)]">{{ m.model }}</span>
                <span class="tabular-nums text-[var(--text-muted)]">{{ num(m.requests) }}</span>
              </li>
            </ul>
          </div>
        </section>
      </div>

      <!-- C：紧凑工作台 -->
      <div v-else class="space-y-3">
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-6">
          <div v-for="k in kpis" :key="k.label" class="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
            <p class="text-[10px] text-[var(--text-muted)]">{{ k.label }}</p>
            <p class="mt-0.5 text-base font-semibold tabular-nums text-[var(--text-strong)]">{{ k.value }}</p>
          </div>
          <div class="rounded-lg border border-primary-200 bg-primary-50 px-3 py-2.5 dark:border-primary-900 dark:bg-primary-950/40">
            <p class="text-[10px] text-primary-700 dark:text-primary-300">余额</p>
            <p class="mt-0.5 text-base font-semibold tabular-nums text-primary-700 dark:text-primary-200">{{ money(balance) }}</p>
          </div>
          <div class="flex items-center justify-center rounded-lg border border-[var(--border)] text-[11px] text-[var(--text-muted)]">充值</div>
        </div>

        <div class="grid grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
          <section class="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
            <div class="mb-2 flex items-center justify-between">
              <p class="text-xs font-medium text-[var(--text-strong)]">用量趋势</p>
              <span class="text-[10px] text-[var(--text-muted)">近 7 天</span>
            </div>
            <div class="flex h-36 items-end gap-1">
              <div v-for="(bar, i) in bars" :key="i" class="flex-1 bg-primary-500/70" :style="{ height: bar + '%' }"></div>
            </div>
          </section>
          <section class="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
            <p class="border-b border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--text-strong)]">模型用量</p>
            <ul>
              <li v-for="m in models.slice(0, 6)" :key="m.model" class="flex items-center justify-between border-b border-[var(--border)] px-3 py-2 text-[11px] last:border-0">
                <span class="truncate text-[var(--text)]">{{ m.model }}</span>
                <span class="tabular-nums text-[var(--text-muted)]">{{ num(m.requests) }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import AppLayout from '@/components/layout/AppLayout.vue'
import { useAuthStore } from '@/stores/auth'
import { usageAPI, type UserDashboardStats } from '@/api/usage'
import type { ModelStat } from '@/types'

const route = useRoute()
const auth = useAuthStore()
const variant = computed(() => String(route.params.variant || 'a'))
const variantLabel = computed(() => ({ a: 'A · 深色主视觉', b: 'B · 全浅色极简', c: 'C · 紧凑工作台' }[variant.value] || 'A'))

const loading = ref(true)
const balance = computed(() => auth.user?.balance || 0)
const stats = ref<UserDashboardStats>({
  total_api_keys: 0,
  active_api_keys: 0,
  today_requests: 0,
  total_requests: 0,
  today_cost: 0,
  today_actual_cost: 0,
  total_cost: 0,
  total_actual_cost: 0
} as UserDashboardStats)
const models = ref<ModelStat[]>([])
const bars = ref<number[]>([])

function num(value: number): string {
  return (value || 0).toLocaleString()
}

function money(value: number): string {
  return '$' + (value || 0).toFixed(2)
}

const kpis = computed(() => [
  { label: 'API 密钥', value: num(stats.value.total_api_keys), hint: num(stats.value.active_api_keys) + ' 个启用' },
  { label: '今日请求', value: num(stats.value.today_requests), hint: '累计 ' + num(stats.value.total_requests) },
  { label: '今日消耗', value: money(stats.value.today_actual_cost), hint: '原价 ' + money(stats.value.today_cost) },
  { label: '累计消耗', value: money(stats.value.total_actual_cost), hint: '原价 ' + money(stats.value.total_cost) }
])

onMounted(async () => {
  try {
    await auth.refreshUser()
    const data = await usageAPI.getDashboardStats()
    stats.value = data
    const modelsRes = await usageAPI.getDashboardModels({})
    models.value = modelsRes.models || []
    const trend = await usageAPI.getDashboardTrend({})
    const points = (trend.trend || []).slice(-7)
    const max = Math.max(1, ...points.map((p) => p.requests || 0))
    bars.value = points.map((p) => Math.max(6, Math.round(((p.requests || 0) / max) * 100)))
    if (bars.value.length === 0) bars.value = [30, 55, 40, 70, 52, 84, 60]
  } catch (error) {
    console.warn('design lab load failed', error)
  } finally {
    loading.value = false
  }
})
</script>

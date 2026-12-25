<template>
  <div class="min-h-screen bg-gray-50 dark:bg-dark-950">
    <PlazaNavBar />

    <main class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <header class="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div class="flex items-center gap-3">
            <h1 class="text-xl font-semibold text-gray-950 dark:text-white">{{ t('pareto.title') }}</h1>
            <RouterLink
              to="/model-plaza"
              class="text-xs text-primary-600 hover:text-primary-700 dark:text-primary-400"
            >{{ t('pareto.backToPlaza') }}</RouterLink>
          </div>
          <p class="mt-1 text-xs text-gray-500 dark:text-dark-400">
            {{ t('pareto.subtitle', { count: stats.count, date: stats.indexDate }) }}
          </p>
        </div>

        <div class="inline-flex rounded-full border border-gray-200 p-0.5 text-xs dark:border-dark-700">
          <button
            v-for="option in viewOptions"
            :key="option.value"
            type="button"
            class="rounded-full px-3 py-1 transition-colors"
            :class="viewMode === option.value
              ? 'bg-primary-600 text-white'
              : 'text-gray-500 hover:text-gray-900 dark:text-dark-400 dark:hover:text-white'"
            @click="viewMode = option.value"
          >{{ option.label }}</button>
        </div>
      </header>

      <div v-if="loading" class="rounded-xl border border-gray-200 bg-white p-10 text-center text-sm text-gray-500 dark:border-dark-700 dark:bg-dark-900 dark:text-dark-400">
        {{ t('pareto.state.loading') }}
      </div>

      <div v-else-if="error" class="rounded-xl border border-gray-200 bg-white p-10 text-center dark:border-dark-700 dark:bg-dark-900">
        <p class="text-sm text-gray-600 dark:text-dark-300">{{ t('pareto.state.error') }}</p>
        <button
          type="button"
          class="mt-3 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700"
          @click="load"
        >{{ t('pareto.state.retry') }}</button>
      </div>

      <template v-else>
        <section class="mb-5 grid gap-4 md:grid-cols-3">
          <article
            v-for="card in spotlights"
            :key="card.key"
            class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900"
          >
            <p class="text-[10px] uppercase tracking-[0.12em] text-gray-400 dark:text-dark-500">{{ card.label }}</p>
            <div class="mt-1.5 flex items-center gap-2">
              <span class="h-2 w-2 rounded-full" :style="{ background: creatorColor(card.creator, isDark) }"></span>
              <h2 class="truncate text-base font-semibold text-gray-950 dark:text-white">{{ card.model }}</h2>
            </div>
            <p class="mt-1 text-xs text-gray-500 dark:text-dark-400">{{ card.note }}</p>
          </article>
        </section>

        <section class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div class="min-w-0 rounded-xl border border-gray-200 bg-white p-3 dark:border-dark-700 dark:bg-dark-900">
            <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-[11px] text-gray-500 dark:text-dark-400">
              <span class="inline-flex items-center gap-1.5">
                <i class="h-2 w-2 rounded-full bg-gray-900 dark:bg-gray-200"></i>{{ t('pareto.legend.official') }}
              </span>
              <span class="inline-flex items-center gap-1.5">
                <i class="h-2 w-2 rotate-45 bg-primary-500"></i>{{ t('pareto.legend.site') }}
              </span>
              <span class="inline-flex items-center gap-1.5 text-gray-400 dark:text-dark-500">
                <svg width="16" height="2" viewBox="0 0 16 2" aria-hidden="true">
                  <line x1="0" y1="1" x2="16" y2="1" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 3" />
                </svg>
                {{ t('pareto.legend.frontierOfficial') }}
              </span>
              <span class="inline-flex items-center gap-1.5 text-primary-600 dark:text-primary-400">
                <svg width="16" height="2" viewBox="0 0 16 2" aria-hidden="true">
                  <line x1="0" y1="1" x2="16" y2="1" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 3" />
                </svg>
                {{ t('pareto.legend.frontierSite') }}
              </span>

              <span class="ml-auto flex flex-wrap items-center gap-3">
                <button
                  v-for="creator in creators"
                  :key="creator"
                  type="button"
                  class="inline-flex items-center gap-1.5 transition-opacity"
                  :class="hiddenCreators.has(creator) ? 'opacity-30' : 'opacity-100'"
                  @click="toggleCreator(creator)"
                >
                  <i class="h-1.5 w-1.5 rounded-full" :style="{ background: creatorColor(creator, isDark) }"></i>
                  <span class="text-gray-700 dark:text-dark-300">{{ creator }}</span>
                </button>
              </span>
            </div>

            <ParetoScatterChart
              v-if="visiblePoints.length > 0"
              :points="visiblePoints"
              :highlight-model="hoverModel"
              :labels="chartLabels"
              :height="560"
              @hover-model="hoverModel = $event"
            />
            <p v-else class="py-16 text-center text-sm text-gray-500 dark:text-dark-400">
              {{ t('pareto.state.empty') }}
            </p>
          </div>

          <aside class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
            <div class="mb-3 flex items-center justify-between text-[11px] text-gray-400 dark:text-dark-500">
              <span class="uppercase tracking-[0.12em]">{{ t('pareto.list.title') }}</span>
              <span>{{ t('pareto.list.subtitle') }}</span>
            </div>
            <ol v-if="topRows.length" class="space-y-1">
              <li
                v-for="(row, index) in topRows"
                :key="row.point.id"
                class="flex cursor-default items-center gap-2 rounded-md px-1.5 py-1.5 text-[11px] hover:bg-gray-50 dark:hover:bg-dark-800"
                @mouseenter="hoverModel = row.point.modelId"
                @mouseleave="hoverModel = null"
              >
                <span
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px]"
                  :class="index === 0 ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300' : 'text-gray-400 dark:text-dark-500'"
                >{{ index + 1 }}</span>
                <i class="h-1.5 w-1.5 shrink-0 rounded-full" :style="{ background: creatorColor(row.point.creator, isDark) }"></i>
                <span class="min-w-0 flex-1 truncate text-gray-800 dark:text-dark-200">{{ row.point.modelName }}</span>
                <span class="w-8 shrink-0 text-right tabular-nums text-gray-900 dark:text-white">{{ row.point.index }}</span>
                <span class="w-16 shrink-0 text-right tabular-nums text-gray-500 dark:text-dark-400">{{ formatUsd(row.point.price) }}</span>
              </li>
            </ol>
            <p v-else class="py-6 text-center text-xs text-gray-400 dark:text-dark-500">{{ t('pareto.list.empty') }}</p>
          </aside>
        </section>

        <footer class="mt-5 space-y-2 text-[11px] leading-relaxed text-gray-500 dark:text-dark-400">
          <p>{{ t('pareto.note.source') }}</p>
          <p v-if="missingPrice.length">
            {{ t('pareto.note.missingPrice', { count: missingPrice.length }) }}
            <span class="break-words text-gray-400 dark:text-dark-500">（{{ missingPrice.join('、') }}）</span>
          </p>
          <p v-if="missingIndex.length">
            {{ t('pareto.note.missingIndex', { count: missingIndex.length }) }}
            <button type="button" class="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400" @click="showMissing = !showMissing">
              {{ t('pareto.note.missingList') }}
            </button>
            <span v-if="showMissing" class="mt-1 block break-words text-gray-400 dark:text-dark-500">
              {{ missingIndex.join('、') }}
            </span>
          </p>
        </footer>
      </template>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import PlazaNavBar from '@/components/modelPlaza/PlazaNavBar.vue'
import ParetoScatterChart from '@/components/pareto/ParetoScatterChart.vue'
import { getModelPlaza, type ModelPlazaResponse } from '@/api/modelPlaza'
import indexSnapshot from '@/constants/paretoIndex.json'
import type { ParetoIndexSnapshot, ParetoPoint } from '@/lib/pareto/types'
import { buildParetoPoints } from '@/lib/pareto/plaza'
import { formatUsd } from '@/lib/pareto/frontier'
import { creatorColor } from '@/lib/pareto/colors'

const { t, locale } = useI18n()

const snapshot = indexSnapshot as ParetoIndexSnapshot

const loading = ref(true)
const error = ref(false)
const response = ref<ModelPlazaResponse | null>(null)
const viewMode = ref<'all' | 'official' | 'site'>('all')
const hiddenCreators = ref(new Set<string>())
const hoverModel = ref<string | null>(null)
const showMissing = ref(false)

const viewOptions = computed(() => [
  { value: 'all' as const, label: t('pareto.view.all') },
  { value: 'official' as const, label: t('pareto.view.official') },
  { value: 'site' as const, label: t('pareto.view.site') }
])

const isDark = ref(false)
onMounted(() => {
  isDark.value = document.documentElement.classList.contains('dark')
})

const built = computed(() => buildParetoPoints(response.value, snapshot))
const allPoints = computed(() => built.value.points)
const missingIndex = computed(() => built.value.missingIndex)
const missingPrice = computed(() => built.value.missingPrice)

const creators = computed(() => [...new Set(allPoints.value.map((point) => point.creator))])

const visiblePoints = computed(() =>
  allPoints.value
    .filter((point) => (viewMode.value === 'all' ? true : point.isSite === (viewMode.value === 'site')))
    .filter((point) => !hiddenCreators.value.has(point.creator))
)

const stats = computed(() => ({
  count: new Set(allPoints.value.map((point) => point.modelId)).size,
  indexDate: formatDate(built.value.indexFetchedAt)
}))

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { month: '2-digit', day: '2-digit' }).format(date)
}

function toggleCreator(creator: string) {
  const next = new Set(hiddenCreators.value)
  if (next.has(creator)) next.delete(creator)
  else next.add(creator)
  hiddenCreators.value = next
}

/** 卡片只取本站价那一套（用户真正付的钱）。 */
const sitePoints = computed(() => allPoints.value.filter((point) => point.isSite))

const spotlights = computed(() => {
  const points = sitePoints.value
  if (!points.length) return []
  const best = points.reduce((a, b) => (b.index > a.index ? b : a))

  // 「高分档里最便宜」：只和最高分差 20% 以内的模型里挑最便宜的，避免选出「又便宜又不会干活」的。
  const strong = points.filter((point) => point.index >= best.index * 0.8)
  const value = strong.reduce((a, b) => (b.price < a.price ? b : a))

  // 「与官方的价差」：同模型官方价 / 本站价，取差距最大的那个当例子。
  const byModel = new Map<string, { site?: ParetoPoint; official?: ParetoPoint }>()
  for (const point of allPoints.value) {
    const entry = byModel.get(point.modelId) ?? {}
    if (point.isSite) entry.site = point
    else entry.official = point
    byModel.set(point.modelId, entry)
  }
  let saving: { site: ParetoPoint; pct: number } | null = null
  for (const entry of byModel.values()) {
    if (!entry.site || !entry.official || entry.official.price <= 0) continue
    const pct = (entry.site.price / entry.official.price) * 100
    if (!saving || pct < saving.pct) saving = { site: entry.site, pct }
  }

  const cards = [
    {
      key: 'best',
      label: t('pareto.spotlight.best'),
      model: best.modelName,
      creator: best.creator,
      note: t('pareto.spotlight.bestNote', { index: best.index })
    },
    {
      key: 'value',
      label: t('pareto.spotlight.value'),
      model: value.modelName,
      creator: value.creator,
      note: t('pareto.spotlight.valueNote', { index: value.index, price: formatUsd(value.price) })
    }
  ]

  if (saving) {
    cards.push({
      key: 'saving',
      label: t('pareto.spotlight.saving'),
      model: saving.site.modelName,
      creator: saving.site.creator,
      note: t('pareto.spotlight.savingNote', { pct: saving.pct.toFixed(0) })
    })
  }

  return cards
})

const topRows = computed(() => {
  const seen = new Set<string>()
  const rows: ParetoPoint[] = []
  for (const point of [...sitePoints.value].sort((a, b) => b.index - a.index)) {
    if (seen.has(point.modelId)) continue
    seen.add(point.modelId)
    rows.push(point)
  }
  return rows.slice(0, 15).map((point) => ({ point }))
})

const chartLabels = computed(() => ({
  index: t('pareto.axis.index'),
  price: t('pareto.axis.price'),
  official: t('pareto.legend.official'),
  site: t('pareto.legend.site'),
  group: t('pareto.axis.group'),
  empty: t('pareto.state.empty')
}))

async function load() {
  loading.value = true
  error.value = false
  try {
    response.value = await getModelPlaza()
  } catch {
    error.value = true
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

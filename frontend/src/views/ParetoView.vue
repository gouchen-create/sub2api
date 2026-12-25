<template>
  <AppLayout>
    <div class="space-y-5">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-3">
          <p class="text-xs text-gray-500 dark:text-dark-400">
            {{ t('pareto.subtitle', { count: stats.count, date: stats.indexDate }) }}
          </p>
          <RouterLink
            to="/model-plaza"
            class="text-xs text-primary-600 hover:text-primary-700 dark:text-primary-400"
          >{{ t('pareto.backToPlaza') }}</RouterLink>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <!-- 口径：单任务成本 / token 价格 -->
          <div class="inline-flex rounded-full border border-gray-200 p-0.5 text-[11px] dark:border-dark-700">
            <button
              v-for="option in metricOptions"
              :key="option.value"
              type="button"
              class="rounded-full px-3 py-1 transition-colors"
              :class="metric === option.value
                ? 'bg-primary-600 text-white'
                : 'text-gray-500 hover:text-gray-900 dark:text-dark-400 dark:hover:text-white'"
              @click="metric = option.value"
            >{{ option.label }}</button>
          </div>

          <div class="inline-flex rounded-full border border-gray-200 p-0.5 text-[11px] dark:border-dark-700">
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

          <div class="inline-flex rounded-full border border-gray-200 p-0.5 text-[11px] dark:border-dark-700">
            <button
              v-for="option in levelOptions"
              :key="option.value"
              type="button"
              class="rounded-full px-3 py-1 transition-colors"
              :class="levelMode === option.value
                ? 'bg-primary-600 text-white'
                : 'text-gray-500 hover:text-gray-900 dark:text-dark-400 dark:hover:text-white'"
              @click="levelMode = option.value"
            >{{ option.label }}</button>
          </div>

          <!-- 模型多选 -->
          <div ref="pickerRef" class="relative">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-[11px] text-gray-700 dark:border-dark-700 dark:text-dark-200"
              @click="pickerOpen = !pickerOpen"
            >
              {{ selectedModels.size === 0 ? t('pareto.picker.all') : t('pareto.picker.selected', { count: selectedModels.size }) }}
              <svg width="9" height="6" viewBox="0 0 9 6" aria-hidden="true">
                <path d="M1 1l3.5 3.5L8 1" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
            </button>

            <div
              v-if="pickerOpen"
              class="absolute right-0 top-full z-30 mt-2 w-[240px] rounded-xl border border-gray-200 bg-white p-2 shadow-lg dark:border-dark-700 dark:bg-dark-800"
            >
              <input
                v-model="query"
                type="text"
                :placeholder="t('pareto.picker.search')"
                class="mb-2 w-full rounded-lg border border-gray-200 px-2.5 py-1.5 text-[11px] focus:border-primary-500 focus:outline-none dark:border-dark-600 dark:bg-dark-900 dark:text-white"
              />
              <div class="mb-1.5 flex items-center justify-between px-1 text-[11px] text-gray-400 dark:text-dark-500">
                <button type="button" class="hover:text-gray-900 dark:hover:text-white" @click="selectAllModels">{{ t('pareto.picker.selectAll') }}</button>
                <button type="button" class="hover:text-gray-900 dark:hover:text-white" @click="clearAllModels">{{ t('pareto.picker.clearAll') }}</button>
              </div>
              <div class="max-h-[260px] overflow-y-auto">
                <label
                  v-for="family in filteredFamilies"
                  :key="family.id"
                  class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[11px] hover:bg-gray-50 dark:hover:bg-dark-700/50"
                >
                  <input
                    type="checkbox"
                    class="h-3 w-3 accent-primary-600"
                    :checked="isPicked(family.id)"
                    @change="toggleModel(family.id)"
                  />
                  <span class="h-1.5 w-1.5 rounded-full" :style="{ background: creatorColor(family.creator, isDark) }"></span>
                  <span class="flex-1 truncate text-gray-700 dark:text-dark-200">{{ family.name }}</span>
                </label>
              </div>
            </div>
          </div>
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
        <section class="grid gap-4 md:grid-cols-3">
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

        <section class="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div class="min-w-0 rounded-xl border border-gray-200 bg-white p-3 dark:border-dark-700 dark:bg-dark-900">
            <!-- 悬停详情：固定在图表上方一行，不遮挡图里的点和标签 -->
            <div data-testid="pareto-hover" class="mb-1 flex h-5 flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px]">
              <template v-if="hoverPoint">
                <span class="inline-flex items-center gap-1.5">
                  <i class="h-1.5 w-1.5 rounded-full" :style="{ background: creatorColor(hoverPoint.creator, isDark) }"></i>
                  <span class="font-medium text-gray-900 dark:text-white">{{ hoverPoint.modelName }}</span>
                </span>
                <span class="text-gray-500 dark:text-dark-400">{{ hoverPoint.level }}</span>
                <span class="text-gray-500 dark:text-dark-400">{{ t('pareto.axis.index') }} {{ hoverPoint.index }}</span>
                <span class="tabular-nums text-gray-700 dark:text-dark-200">{{ formatUsd(xOf(hoverPoint, metric)) }}</span>
                <span class="text-gray-400 dark:text-dark-500">
                  {{ hoverPoint.isSite ? t('pareto.legend.site') : t('pareto.legend.official') }}{{ hoverPoint.groupName ? ' · ' + hoverPoint.groupName : '' }}
                </span>
              </template>
            </div>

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
              :metric="metric"
              :highlight-model="hoverModel"
              :labels="chartLabels"
              :height="620"
              @hover-model="hoverModel = $event"
              @hover-point="hoverPoint = $event"
            />
            <p v-else class="py-16 text-center text-sm text-gray-500 dark:text-dark-400">
              {{ t('pareto.state.empty') }}
            </p>
          </div>

          <aside class="rounded-xl border border-gray-200 bg-white p-4 dark:border-dark-700 dark:bg-dark-900">
            <div class="mb-3 flex items-center justify-between text-[11px] text-gray-400 dark:text-dark-500">
              <span class="uppercase tracking-[0.12em]">{{ t('pareto.list.title') }}</span>
              <span>{{ t('pareto.list.subtitle', { metric: metricLabel }) }}</span>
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
                <span class="w-16 shrink-0 text-right tabular-nums text-gray-500 dark:text-dark-400">{{ formatUsd(xOf(row.point, metric)) }}</span>
              </li>
            </ol>
            <p v-else class="py-6 text-center text-xs text-gray-400 dark:text-dark-500">{{ t('pareto.list.empty') }}</p>
          </aside>
        </section>

        <footer class="space-y-2 text-[11px] leading-relaxed text-gray-500 dark:text-dark-400">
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
    </div>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLayout from '@/components/layout/AppLayout.vue'
import ParetoScatterChart from '@/components/pareto/ParetoScatterChart.vue'
import { getModelPlaza, type ModelPlazaResponse } from '@/api/modelPlaza'
import bundledIndex from '@/constants/paretoIndex.json'
import { getParetoIndexSnapshot } from '@/api/pareto'
import type { ParetoIndexSnapshot, ParetoMetric, ParetoPoint } from '@/lib/pareto/types'
import { buildParetoPoints } from '@/lib/pareto/plaza'
import { formatUsd, pointsPerDollar, xOf } from '@/lib/pareto/frontier'
import { creatorColor } from '@/lib/pareto/colors'

const { t, locale } = useI18n()

// 默认用随代码发布的静态快照；后台同步过 AA 数据后，页面改用后台那份。
const snapshot = ref<ParetoIndexSnapshot>(bundledIndex as ParetoIndexSnapshot)

const loading = ref(true)
const error = ref(false)
const response = ref<ModelPlazaResponse | null>(null)

const metric = ref<ParetoMetric>('task')
const viewMode = ref<'all' | 'official' | 'site'>('all')
// 标签改成悬停才显示，全部等级也不会糊，所以默认直接给全量
const levelMode = ref<'top' | 'all'>('all')
const hiddenCreators = ref(new Set<string>())
const selectedModels = ref(new Set<string>())
const hoverModel = ref<string | null>(null)
const hoverPoint = ref<ParetoPoint | null>(null)
const showMissing = ref(false)

const pickerOpen = ref(false)
const pickerRef = ref<HTMLElement | null>(null)
const query = ref('')

const isDark = ref(false)

function onDocClick(event: MouseEvent) {
  if (!pickerOpen.value) return
  const target = event.target as Node | null
  if (target && pickerRef.value && !pickerRef.value.contains(target)) pickerOpen.value = false
}

onMounted(() => {
  isDark.value = document.documentElement.classList.contains('dark')
  document.addEventListener('mousedown', onDocClick)
})
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocClick))

const metricOptions = computed(() => [
  { value: 'task' as const, label: t('pareto.metric.task') },
  { value: 'token' as const, label: t('pareto.metric.token') }
])
const viewOptions = computed(() => [
  { value: 'all' as const, label: t('pareto.view.all') },
  { value: 'official' as const, label: t('pareto.view.official') },
  { value: 'site' as const, label: t('pareto.view.site') }
])
const levelOptions = computed(() => [
  { value: 'top' as const, label: t('pareto.level.top') },
  { value: 'all' as const, label: t('pareto.level.all') }
])

const built = computed(() => buildParetoPoints(response.value, snapshot.value))
const allPoints = computed(() => built.value.points)
const missingIndex = computed(() => built.value.missingIndex)
const missingPrice = computed(() => built.value.missingPrice)

const metricLabel = computed(() => (metric.value === 'task' ? t('pareto.metric.task') : t('pareto.metric.token')))

const creators = computed(() => [...new Set(allPoints.value.map((point) => point.creator))])

const families = computed(() => {
  const list: Array<{ id: string; name: string; creator: string }> = []
  const seen = new Set<string>()
  for (const point of allPoints.value) {
    if (seen.has(point.modelId)) continue
    seen.add(point.modelId)
    list.push({ id: point.modelId, name: point.modelName, creator: point.creator })
  }
  return list.sort((a, b) => a.name.localeCompare(b.name))
})

const filteredFamilies = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return families.value
  return families.value.filter(
    (family) => family.name.toLowerCase().includes(keyword) || family.id.toLowerCase().includes(keyword)
  )
})

function isPicked(modelId: string): boolean {
  return selectedModels.value.size === 0 || selectedModels.value.has(modelId)
}

function toggleModel(modelId: string) {
  const next = new Set(selectedModels.value.size === 0 ? families.value.map((family) => family.id) : selectedModels.value)
  if (next.has(modelId)) next.delete(modelId)
  else next.add(modelId)
  selectedModels.value = next.size === families.value.length ? new Set() : next
}

function selectAllModels() {
  selectedModels.value = new Set()
}

function clearAllModels() {
  selectedModels.value = new Set(['__none__'])
}

const visiblePoints = computed(() =>
  allPoints.value
    .filter((point) => (viewMode.value === 'all' ? true : point.isSite === (viewMode.value === 'site')))
    .filter((point) => !hiddenCreators.value.has(point.creator))
    .filter((point) => isPicked(point.modelId))
    .filter((point) => levelMode.value === 'all' || point.isTopLevel)
)

const stats = computed(() => ({
  count: built.value.modelCount,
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

/** 卡片与列表只取本站价里「最高等级」那一档（用户真正会买的档位）。 */
const siteTop = computed(() =>
  allPoints.value.filter((point) => point.isSite && point.isTopLevel && !hiddenCreators.value.has(point.creator))
)

const spotlights = computed(() => {
  const points = siteTop.value
  if (!points.length) return []
  const best = points.reduce((a, b) => (b.index > a.index ? b : a))
  const runnerUp = points
    .filter((point) => point.id !== best.id)
    .reduce((a, b) => (b.index > a.index ? b : a), best)

  const near = points.filter((point) => point.index >= best.index - 5)
  const daily = near.reduce((a, b) => (xOf(b, metric.value) < xOf(a, metric.value) ? b : a), near[0]!)
  const value = points.reduce((a, b) => (pointsPerDollar(b, metric.value) > pointsPerDollar(a, metric.value) ? b : a))

  const bestX = xOf(best, metric.value)
  const dailyX = xOf(daily, metric.value)
  const ratio = dailyX > 0 ? Math.max(1, Math.round(bestX / dailyX)) : 1

  return [
    {
      key: 'best',
      label: t('pareto.spotlight.best'),
      model: best.modelName,
      creator: best.creator,
      note: best.index > runnerUp.index
        ? t('pareto.spotlight.bestNote', { index: best.index, diff: best.index - runnerUp.index })
        : t('pareto.spotlight.bestNoteTie', { index: best.index })
    },
    {
      key: 'daily',
      label: t('pareto.spotlight.daily'),
      model: daily.modelName,
      creator: daily.creator,
      note: t('pareto.spotlight.dailyNote', { index: daily.index, ratio })
    },
    {
      key: 'value',
      label: t('pareto.spotlight.value'),
      model: value.modelName,
      creator: value.creator,
      note: t('pareto.spotlight.valueNote', { score: pointsPerDollar(value, metric.value).toFixed(1) })
    }
  ]
})

const topRows = computed(() =>
  [...siteTop.value]
    .sort((a, b) => b.index - a.index)
    .slice(0, 15)
    .map((point) => ({ point }))
)

const chartLabels = computed(() => ({
  index: t('pareto.axis.index'),
  price: metric.value === 'task' ? t('pareto.axis.priceTask') : t('pareto.axis.priceToken'),
  official: t('pareto.legend.official'),
  site: t('pareto.legend.site'),
  group: t('pareto.axis.group'),
  level: t('pareto.axis.level'),
  empty: t('pareto.state.empty')
}))

async function loadSnapshot() {
  try {
    const remote = await getParetoIndexSnapshot()
    if (remote && Array.isArray(remote.families) && remote.families.length > 0) {
      snapshot.value = remote
    }
  } catch {
    // 后台还没配置 AA 密钥时接口可能不可用，继续用随包快照
  }
}

async function load() {
  loading.value = true
  error.value = false
  await loadSnapshot()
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

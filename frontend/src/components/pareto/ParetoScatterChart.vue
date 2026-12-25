<!--
  帕累托散点图：横轴价格（对数），纵轴智力分。

  移植自本地 ai-pareto 的 ParetoChart.vue，并做了三处适配：
  1. 色板/文字色跟随平台深浅色（darkMode: 'class'）；
  2. 横轴支持两种口径（单任务成本 / 每 1M tokens 价格），由 metric 决定；
  3. 文案全部来自 props.labels，由页面注入 i18n。
-->
<template>
  <div ref="wrap" class="relative w-full" :style="{ height: height + 'px' }">
    <Scatter ref="chartRef" :data="chartData" :options="chartOptions" :plugins="chartPlugins" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Chart as ChartJS,
  LinearScale,
  LogarithmicScale,
  LineController,
  LineElement,
  PointElement,
  ScatterController,
  Tooltip,
  type ActiveElement,
  type Chart,
  type ChartData,
  type ChartOptions,
  type Plugin
} from 'chart.js'
import { Scatter } from 'vue-chartjs'
import { computeFrontier, formatUsd, xOf } from '@/lib/pareto/frontier'
import type { ParetoMetric, ParetoPoint } from '@/lib/pareto/types'
import { creatorColor } from '@/lib/pareto/colors'

ChartJS.register(
  LinearScale,
  LogarithmicScale,
  PointElement,
  LineElement,
  LineController,
  ScatterController,
  Tooltip
)

const props = defineProps<{
  points: ParetoPoint[]
  /** 横轴口径 */
  metric: ParetoMetric
  /** 悬停/固定高亮的模型 id（同族各等级一起亮） */
  highlightModel?: string | null
  height?: number
  labels: {
    index: string
    price: string
    official: string
    site: string
    group: string
    level: string
    empty: string
  }
}>()

const emit = defineEmits<{
  (e: 'hover-model', modelId: string | null): void
  (e: 'hover-point', point: ParetoPoint | null): void
}>()

const wrap = ref<HTMLElement | null>(null)
const chartRef = ref<{ chart?: Chart<'scatter'> } | null>(null)
const width = ref(1200)
let observer: ResizeObserver | null = null
let themeObserver: MutationObserver | null = null
const isDark = ref(false)

function syncTheme() {
  isDark.value = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
}

onMounted(() => {
  syncTheme()
  themeObserver = new MutationObserver(syncTheme)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

  if (wrap.value) {
    observer = new ResizeObserver((entries) => {
      width.value = entries[0]?.contentRect.width ?? width.value
    })
    observer.observe(wrap.value)
  }
  requestAnimationFrame(() => requestAnimationFrame(() => chartRef.value?.chart?.resize()))
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  themeObserver?.disconnect()
  themeObserver = null
})

const colors = computed(() => ({
  text: isDark.value ? '#cbd5e1' : '#4b5563',
  grid: isDark.value ? 'rgba(148,163,184,0.14)' : 'rgba(107,114,128,0.13)',
  quadrantCheap: isDark.value ? 'rgba(20,184,166,0.12)' : 'rgba(151,214,178,0.30)',
  quadrantBad: isDark.value ? 'rgba(148,163,184,0.08)' : 'rgba(148,163,184,0.13)',
  familyLine: isDark.value ? 'rgba(226,232,240,0.18)' : 'rgba(17,24,39,0.14)',
  familyLineActive: isDark.value ? 'rgba(45,212,191,0.85)' : 'rgba(17,24,39,0.6)',
  frontierOfficial: isDark.value ? 'rgba(203,213,225,0.9)' : 'rgba(55,65,81,0.85)',
  frontierSite: '#14b8a6'
}))

const yMax = computed(() => {
  const max = props.points.reduce((best, point) => Math.max(best, point.index), 0)
  return Math.max(70, Math.ceil(max / 10) * 10)
})
const ySplit = computed(() => yMax.value / 2)

const officialPoints = computed(() => props.points.filter((point) => !point.isSite))
const sitePoints = computed(() => props.points.filter((point) => point.isSite))

const officialFrontier = computed(() => computeFrontier(officialPoints.value, props.metric))
const siteFrontier = computed(() => computeFrontier(sitePoints.value, props.metric))

const creators = computed(() => [...new Set(props.points.map((point) => point.creator))])

const hoveredModel = computed(() => props.highlightModel ?? null)

/** 一个数据集 = 某厂商的官方点 或 某厂商的本站点。 */
const series = computed(() => {
  const list: Array<{ creator: string; rows: ParetoPoint[]; isSite: boolean }> = []
  for (const creator of creators.value) {
    const rows = officialPoints.value.filter((point) => point.creator === creator)
    if (rows.length) list.push({ creator, rows, isSite: false })
  }
  for (const creator of creators.value) {
    const rows = sitePoints.value.filter((point) => point.creator === creator)
    if (rows.length) list.push({ creator, rows, isSite: true })
  }
  return list
})

function geometricMean(values: number[]): number | null {
  const usable = values.filter((value) => value > 0)
  if (!usable.length) return null
  const meanLog = usable.reduce((sum, value) => sum + Math.log(value), 0) / usable.length
  return Math.exp(meanLog)
}

const splitPrice = computed(() => {
  const officialMean = geometricMean(officialPoints.value.map((point) => xOf(point, props.metric)))
  const siteMean = geometricMean(sitePoints.value.map((point) => xOf(point, props.metric)))
  return officialMean ?? siteMean ?? null
})

const bounds = computed(() => {
  const values = props.points.map((point) => xOf(point, props.metric)).filter((value) => value > 0)
  if (!values.length) return { min: 0.01, max: 10 }
  // 只留一点点边距：左边空白太多会把点全挤到右边
  return { min: Math.min(...values) * 0.92, max: Math.max(...values) * 1.1 }
})

/** 对数刻度：每个数量级取 1/2/3/5/7，再按画布宽度抽稀。 */
const ticks = computed(() => {
  const { min, max } = bounds.value
  const values: number[] = []
  for (let exponent = Math.floor(Math.log10(min)); exponent <= Math.ceil(Math.log10(max)); exponent += 1) {
    for (const mantissa of [1, 2, 3, 5, 7]) {
      const value = Number((mantissa * 10 ** exponent).toPrecision(2))
      if (value >= min && value <= max) values.push(value)
    }
  }
  const unique = [...new Set(values)].sort((a, b) => a - b)
  const limit = width.value < 520 ? 5 : width.value < 1000 ? 8 : 10
  if (unique.length <= limit) return unique
  const step = Math.ceil(unique.length / limit)
  return unique.filter((_, index) => index % step === 0 || index === unique.length - 1)
})

const chartData = computed<ChartData<'scatter'>>({
  get() {
    const datasets: ChartData<'scatter'>['datasets'] = series.value.map((group) => {
      const base = creatorColor(group.creator, isDark.value)
      const active = hoveredModel.value
      return {
        label: (group.isSite ? 'site::' : 'official::') + group.creator,
        data: group.rows.map((point) => ({ x: xOf(point, props.metric), y: point.index })),
        showLine: false,
        pointStyle: group.isSite ? ('rectRot' as const) : ('circle' as const),
        pointRadius: (ctx) => {
          const row = group.rows[ctx.dataIndex]
          if (active) return row?.modelId === active ? 6 : 3.5
          return row?.isTopLevel ? 5 : 4
        },
        pointHoverRadius: 7,
        pointHitRadius: 12,
        pointBackgroundColor: (ctx) => {
          const row = group.rows[ctx.dataIndex]
          if (active && row?.modelId !== active) return withAlpha(base, 0.3)
          return base
        },
        pointBorderColor: isDark.value ? '#0f172a' : '#ffffff',
        pointBorderWidth: 1
      }
    })
    return { datasets }
  },
  set() {
    /* 数据由 props 推导，不接受外部写入 */
  }
})

function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')'
}

const metaByDataset = computed(() => series.value.map((group) => group.rows))

/** 四象限：竖线取官方点的几何均价，横线取纵轴一半。 */
const quadrantPlugin: Plugin<'scatter'> = {
  id: 'paretoQuadrant',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart
    const cut = splitPrice.value
    if (!cut) return
    const splitX = Math.min(Math.max(scales.x.getPixelForValue(cut), chartArea.left), chartArea.right)
    const splitY = Math.min(Math.max(scales.y.getPixelForValue(ySplit.value), chartArea.top), chartArea.bottom)

    ctx.save()
    ctx.fillStyle = colors.value.quadrantCheap
    ctx.fillRect(chartArea.left, chartArea.top, splitX - chartArea.left, splitY - chartArea.top)
    ctx.fillStyle = colors.value.quadrantBad
    ctx.fillRect(splitX, splitY, chartArea.right - splitX, chartArea.bottom - splitY)

    ctx.strokeStyle = colors.value.grid
    ctx.lineWidth = 1
    ctx.setLineDash([3, 3])
    ctx.beginPath()
    ctx.moveTo(chartArea.left, splitY)
    ctx.lineTo(chartArea.right, splitY)
    ctx.stroke()

    ctx.strokeStyle = colors.value.frontierOfficial
    ctx.lineWidth = 1.2
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(splitX, chartArea.top)
    ctx.lineTo(splitX, chartArea.bottom)
    ctx.stroke()
    ctx.restore()
  }
}

/** 同一模型、同一系列（官方或本站）的各等级之间连一条浅色实线。 */
const familyLinePlugin: Plugin<'scatter'> = {
  id: 'paretoFamilyLines',
  beforeDatasetsDraw(chart) {
    // 平时不画任何连线；悬停某个模型时，才把它本站/官方两条系列各自的等级连起来。
    if (!hoveredModel.value) return
    const grouped = new Map<string, ParetoPoint[]>()
    for (const point of props.points) {
      if (point.modelId !== hoveredModel.value) continue
      const key = point.modelId + (point.isSite ? '::site' : '::official')
      const list = grouped.get(key) ?? []
      list.push(point)
      grouped.set(key, list)
    }

    const { ctx } = chart
    ctx.save()
    for (const rows of grouped.values()) {
      if (rows.length < 2) continue
      const sorted = [...rows].sort((a, b) => xOf(a, props.metric) - xOf(b, props.metric))
      ctx.strokeStyle = colors.value.familyLineActive
      ctx.lineWidth = 1.6
      ctx.setLineDash([])
      ctx.beginPath()
      sorted.forEach((point, index) => {
        const px = chart.scales.x.getPixelForValue(xOf(point, props.metric))
        const py = chart.scales.y.getPixelForValue(point.index)
        if (index === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      })
      ctx.stroke()
    }
    ctx.restore()
  }
}

/** 两条阶梯前沿。 */
const frontierPlugin: Plugin<'scatter'> = {
  id: 'paretoFrontier',
  beforeDatasetsDraw(chart) {
    const { ctx } = chart
    // 前沿就是相邻前沿点之间的直线段。价格相差不到 3% 的点视作同一个价位，
    // 只保留分数更高的那个，避免出现一堆竖直的「台阶」。
    const drawPath = (raw: ParetoPoint[], color: string) => {
      const points: ParetoPoint[] = []
      for (const point of raw) {
        const price = xOf(point, props.metric)
        const last = points[points.length - 1]
        if (last && Math.abs(price - xOf(last, props.metric)) / xOf(last, props.metric) < 0.08) {
          if (point.index > last.index) points[points.length - 1] = point
          continue
        }
        points.push(point)
      }
      if (points.length < 2) return
      ctx.beginPath()
      ctx.strokeStyle = color
      ctx.lineWidth = 1.8
      ctx.setLineDash([5, 4])
      points.forEach((point, index) => {
        const px = chart.scales.x.getPixelForValue(xOf(point, props.metric))
        const py = chart.scales.y.getPixelForValue(point.index)
        if (index === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      })
      ctx.stroke()
      ctx.setLineDash([])
    }
    drawPath(officialFrontier.value, colors.value.frontierOfficial)
    drawPath(siteFrontier.value, colors.value.frontierSite)
  }
}

/** 标签：每个点都试一次，二维避让，放不下就不画。 */
const labelPlugin: Plugin<'scatter'> = {
  id: 'paretoLabels',
  afterDatasetsDraw(chart) {
    const { ctx } = chart
    ctx.save()
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = []

    // 所有数据点也占位置：标签不能压在任何一个点上
    const dots = props.points
      .map((point) => ({
        x: chart.scales.x.getPixelForValue(xOf(point, props.metric)),
        y: chart.scales.y.getPixelForValue(point.index)
      }))
      .filter((dot) => Number.isFinite(dot.x) && Number.isFinite(dot.y))

    const hitsDot = (rect: { x1: number; y1: number; x2: number; y2: number }) =>
      dots.some((dot) => dot.x >= rect.x1 - 4 && dot.x <= rect.x2 + 4 && dot.y >= rect.y1 - 4 && dot.y <= rect.y2 + 4)

    const overlaps = (rect: { x1: number; y1: number; x2: number; y2: number }) =>
      hitsDot(rect) || placed.some((other) => !(rect.x2 < other.x1 || rect.x1 > other.x2 || rect.y2 < other.y1 || rect.y1 > other.y2))

    // 平时不标任何点；悬停某个模型时，把它的官方/本站各等级全部标出来。
    if (!hoveredModel.value) return
    const rows = props.points
      .filter((point) => point.modelId === hoveredModel.value)
      .sort((a, b) => b.index - a.index)
    // 点越多字号越小，保证尽量多的标签能放下
    const fontSize = props.points.length > 120 ? 8.5 : props.points.length > 60 ? 9.5 : 10.5

    for (const point of rows) {
      const px = chart.scales.x.getPixelForValue(xOf(point, props.metric))
      const py = chart.scales.y.getPixelForValue(point.index)
      ctx.font = fontSize + 'px Inter, "PingFang SC", "Microsoft YaHei", sans-serif'
      const levelTag = point.level === 'default' ? '' : ' (' + point.level + ')'
      const text = point.modelName + (point.isSite ? ' 本站' + levelTag : levelTag)
      const width = ctx.measureText(text).width

      // 候选位置分三圈（近 / 中 / 远），每圈八个方向，一共 24 个位置轮流试
      const ring = (radius: number) => {
        const near = Math.round(radius)
        const left = { dx: -width - near, dy: 0, align: 'left' as const }
        const right = { dx: near, dy: 0, align: 'left' as const }
        const above = { dx: -width / 2, dy: -near, align: 'center' as const }
        const below = { dx: -width / 2, dy: near, align: 'center' as const }
        const aboveLeft = { dx: -width - near, dy: -near, align: 'left' as const }
        const aboveRight = { dx: near, dy: -near, align: 'left' as const }
        const belowLeft = { dx: -width - near, dy: near, align: 'left' as const }
        const belowRight = { dx: near, dy: near, align: 'left' as const }
        return point.isSite
          ? [left, aboveLeft, belowLeft, above, below, right, aboveRight, belowRight]
          : [right, aboveRight, belowRight, above, below, left, aboveLeft, belowLeft]
      }
      const candidates = [...ring(11), ...ring(22), ...ring(34)]

      const draw = (candidate: (typeof candidates)[number], alpha: number) => {
        ctx.globalAlpha = alpha
        ctx.textBaseline = 'middle'
        ctx.textAlign = candidate.align
        ctx.lineWidth = 3
        ctx.strokeStyle = isDark.value ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.94)'
        ctx.lineJoin = 'round'
        ctx.strokeText(text, px + candidate.dx, py + candidate.dy)
        // 文字颜色跟点一致
        ctx.fillStyle = creatorColor(point.creator, isDark.value)
        ctx.fillText(text, px + candidate.dx, py + candidate.dy)
        ctx.globalAlpha = 1
      }

      let drawn = false
      for (const candidate of candidates) {
        const rect = {
          x1: px + candidate.dx - 4,
          y1: py + candidate.dy - fontSize - 2,
          x2: px + candidate.dx + width + 4,
          y2: py + candidate.dy + 4
        }
        if (rect.x1 < chart.chartArea.left - 4 || rect.x2 > chart.chartArea.right + 4) continue
        if (overlaps(rect)) continue
        placed.push(rect)
        draw(candidate, 1)
        drawn = true
        break
      }

      // 实在挤不下也要标出来（宁可淡一点，也不漏点）
      if (!drawn) {
        const fallback = candidates[0]!
        placed.push({
          x1: px + fallback.dx - 4,
          y1: py + fallback.dy - fontSize - 2,
          x2: px + fallback.dx + width + 4,
          y2: py + fallback.dy + 4
        })
        draw(fallback, 0.55)
      }
    }
    ctx.restore()
  }
}

const chartPlugins: Plugin<'scatter'>[] = [quadrantPlugin, familyLinePlugin, frontierPlugin, labelPlugin]

const chartOptions = computed<ChartOptions<'scatter'>>(() => {
  const { min, max } = bounds.value
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    normalized: true,
    interaction: { mode: 'nearest', intersect: true },
    layout: { padding: { top: 8, right: 12, bottom: 4, left: 4 } },
    scales: {
      x: {
        type: 'logarithmic',
        min,
        max,
        grid: { color: colors.value.grid, drawTicks: false },
        border: { display: false },
        ticks: {
          color: colors.value.text,
          autoSkip: false,
          maxRotation: 0,
          minRotation: 0,
          font: { size: 9 },
          callback: (value) => (ticks.value.includes(Number(value)) ? formatUsd(Number(value)) : '')
        },
        title: { display: true, text: props.labels.price, color: colors.value.text, font: { size: 10 } }
      },
      y: {
        min: 0,
        max: yMax.value,
        grid: { color: colors.value.grid, drawTicks: false },
        border: { display: false },
        ticks: { color: colors.value.text, stepSize: 10, font: { size: 9 } },
        title: { display: true, text: props.labels.index, color: colors.value.text, font: { size: 10 } }
      }
    },
    plugins: {
      legend: { display: false },
      // 不用画布内的浮层 tooltip：它会盖住点和标签。改成把悬停信息抛给页面，
      // 由页面在图表上方固定的一行里展示，永远不会压住图。
      tooltip: { enabled: false }
    },
    onLeave: () => {
      emit('hover-model', null)
      emit('hover-point', null)
    },
    onHover: (_event, elements: ActiveElement[]) => {
      const first = elements[0]
      if (!first) {
        emit('hover-model', null)
        emit('hover-point', null)
        return
      }
      const row = metaByDataset.value[first.datasetIndex]?.[first.index] ?? null
      emit('hover-model', row ? row.modelId : null)
      emit('hover-point', row)
    }
  }
})
</script>

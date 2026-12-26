<template>
  <div>
    <!-- 方案切换条（仅用于对比，不属于方案本身） -->
    <div class="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-black/80 px-2 py-1.5 text-xs text-white shadow-xl backdrop-blur">
      <span class="px-2 text-white/50">方案</span>
      <RouterLink v-for="v in ['a', 'b', 'c']" :key="v" :to="'/mock/' + v"
        class="rounded-full px-3 py-1" :class="variant === v ? 'bg-white text-black' : 'text-white/70 hover:text-white'">
        {{ v.toUpperCase() }}
      </RouterLink>
    </div>

    <!-- ============ A：深色科技大屏 ============ -->
    <div v-if="variant === 'a'" class="min-h-screen bg-[#06080f] text-white">
      <div class="pointer-events-none fixed inset-0 opacity-70"
        style="background:radial-gradient(900px 420px at 18% -8%, rgba(56,117,246,.35), transparent 60%), radial-gradient(700px 360px at 88% 6%, rgba(57,217,231,.18), transparent 65%)"></div>
      <div class="relative mx-auto max-w-[1180px] px-8">
        <header class="flex items-center justify-between py-6">
          <div class="flex items-center gap-2.5">
            <img src="/logo.svg" class="h-8 w-8 rounded-lg" alt="" />
            <span class="text-[15px] font-semibold tracking-tight">辰数 AI</span>
            <span class="ml-2 rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-white/55">API 中转</span>
          </div>
          <nav class="hidden gap-7 text-[13px] text-white/60 md:flex">
            <span class="text-white">模型与价格</span><span>接入文档</span><span>状态</span><span>控制台</span>
          </nav>
          <div class="flex items-center gap-2">
            <span class="rounded-lg border border-white/15 px-3.5 py-2 text-[13px] text-white/80">登录</span>
            <span class="rounded-lg bg-[#3875f6] px-3.5 py-2 text-[13px] font-medium">免费领取额度</span>
          </div>
        </header>

        <section class="grid gap-12 py-16 lg:grid-cols-[1.15fr_1fr] lg:items-center">
          <div>
            <p class="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-[11px] text-white/60">
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>全部线路可用 · 平均响应 6.38s
            </p>
            <h1 class="mt-6 text-[52px] font-semibold leading-[1.08] tracking-[-0.02em]">
              一个 Key，<br />
              接通 <span class="bg-[linear-gradient(90deg,#7EA5FF,#39D9E7)] bg-clip-text text-transparent">37 个旗舰模型</span>
            </h1>
            <p class="mt-5 max-w-[460px] text-[15px] leading-relaxed text-white/55">
              OpenAI、Claude、Gemini、DeepSeek 全兼容协议，同一套计费口径，实时按官方价倍率结算。
            </p>
            <div class="mt-8 flex items-center gap-3">
              <span class="rounded-xl bg-[#3875f6] px-5 py-2.5 text-sm font-medium shadow-[0_0_28px_rgba(56,117,246,.45)]">获取 API Key</span>
              <span class="rounded-xl border border-white/15 px-5 py-2.5 text-sm text-white/80">查看价目</span>
            </div>
          </div>

          <div class="rounded-2xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur">
            <div class="grid grid-cols-3 gap-3">
              <div v-for="s in stats" :key="s.label" class="rounded-xl border border-white/8 bg-white/[0.03] p-3.5">
                <p class="text-[10px] text-white/45">{{ s.label }}</p>
                <p class="mt-1.5 font-mono text-[19px] tracking-tight">{{ s.value }}</p>
              </div>
            </div>
            <div class="mt-5 space-y-1">
              <p class="mb-2 text-[11px] text-white/40">热门模型 · 每百万 token 实付</p>
              <div v-for="m in models" :key="m.name" class="flex items-center justify-between rounded-lg px-2.5 py-2 text-[13px] hover:bg-white/[0.04]">
                <span class="flex items-center gap-2 text-white/85"><span class="h-1.5 w-1.5 rounded-full" :style="{ background: m.color }"></span>{{ m.name }}</span>
                <span class="font-mono text-white/55">{{ m.price }}</span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- ============ B：浅色高级 SaaS ============ -->
    <div v-else-if="variant === 'b'" class="min-h-screen bg-white text-[#0b1220]">
      <div class="mx-auto max-w-[1120px] px-8">
        <header class="flex items-center justify-between border-b border-[#eceef2] py-5">
          <div class="flex items-center gap-2.5">
            <img src="/logo.svg" class="h-7 w-7 rounded-md" alt="" />
            <span class="text-[15px] font-semibold">辰数 AI</span>
          </div>
          <nav class="hidden gap-8 text-[13px] text-[#5b6472] md:flex">
            <span class="text-[#0b1220]">模型</span><span>价格</span><span>文档</span><span>状态</span>
          </nav>
          <span class="rounded-lg bg-[#0b1220] px-4 py-2 text-[13px] font-medium text-white">开始使用</span>
        </header>

        <section class="py-20 text-center">
          <p class="text-[12px] font-medium uppercase tracking-[0.18em] text-[#8b93a1]">Unified LLM Gateway</p>
          <h1 class="mx-auto mt-5 max-w-[720px] text-[46px] font-semibold leading-[1.12] tracking-[-0.02em]">
            把 37 个模型的账单，收进一张表
          </h1>
          <p class="mx-auto mt-5 max-w-[520px] text-[15px] leading-relaxed text-[#5b6472]">
            兼容 OpenAI / Anthropic 协议，一套 Key 打通全部线路；实付价按分组成员倍率实时计算，月底不再对不上账。
          </p>
          <div class="mt-8 flex justify-center gap-3">
            <span class="rounded-lg bg-[#3875f6] px-5 py-2.5 text-sm font-medium text-white">创建 API Key</span>
            <span class="rounded-lg border border-[#e3e6ec] px-5 py-2.5 text-sm text-[#0b1220]">查看价格表</span>
          </div>
        </section>

        <section class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#eceef2] bg-[#eceef2] md:grid-cols-4">
          <div v-for="s in stats" :key="s.label" class="bg-white px-6 py-5">
            <p class="text-[12px] text-[#8b93a1]">{{ s.label }}</p>
            <p class="mt-2 text-[26px] font-semibold tracking-[-0.02em] tabular-nums">{{ s.value }}</p>
          </div>
        </section>

        <section class="py-14">
          <div class="flex items-end justify-between">
            <h2 class="text-[22px] font-semibold tracking-[-0.01em]">模型与实付价</h2>
            <span class="text-[13px] text-[#8b93a1]">每百万 token</span>
          </div>
          <div class="mt-6 overflow-hidden rounded-xl border border-[#eceef2]">
            <div class="grid grid-cols-[1.6fr_1fr_1fr] bg-[#fafbfc] px-5 py-2.5 text-[12px] text-[#8b93a1]">
              <span>模型</span><span class="text-right">输入</span><span class="text-right">输出</span>
            </div>
            <div v-for="m in models" :key="m.name" class="grid grid-cols-[1.6fr_1fr_1fr] items-center border-t border-[#f1f3f6] px-5 py-3.5 text-[14px]">
              <span class="flex items-center gap-2.5"><span class="h-2 w-2 rounded-full" :style="{ background: m.color }"></span>{{ m.name }}</span>
              <span class="text-right tabular-nums text-[#5b6472]">{{ m.price }}</span>
              <span class="text-right tabular-nums text-[#5b6472]">{{ m.price }}</span>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- ============ C：编辑感浅米色 ============ -->
    <div v-else class="min-h-screen bg-[#faf8f4] text-[#1a1714]">
      <div class="mx-auto max-w-[1080px] px-8">
        <header class="flex items-end justify-between border-b border-[#e2ddd3] py-6">
          <div>
            <p class="text-[11px] uppercase tracking-[0.3em] text-[#8a8175]">Chenshu Relay</p>
            <p class="mt-1 font-serif text-[22px] tracking-tight">辰数 AI</p>
          </div>
          <nav class="flex gap-8 pb-1 text-[13px] text-[#6b6358]">
            <span class="text-[#1a1714] underline decoration-[#1a1714]/30 underline-offset-[6px]">价目</span>
            <span>接入</span><span>状态</span><span>控制台</span>
          </nav>
        </header>

        <section class="grid gap-14 py-20 lg:grid-cols-[1.25fr_1fr]">
          <div>
            <h1 class="font-serif text-[54px] leading-[1.06] tracking-[-0.02em]">
              同样的模型，<br />不一样的价格。
            </h1>
            <p class="mt-6 max-w-[420px] text-[15px] leading-[1.75] text-[#6b6358]">
              37 个旗舰模型走同一条线路，按分组倍率结算，每一笔都能在账单里对上官方价。
            </p>
            <div class="mt-9 flex items-center gap-5 text-[13px]">
              <span class="border-b border-[#1a1714] pb-1">开始接入</span>
              <span class="text-[#8a8175]">查看完整价目 →</span>
            </div>
          </div>
          <div class="border-t border-[#e2ddd3]">
            <div v-for="m in models" :key="m.name" class="flex items-baseline justify-between border-b border-[#e2ddd3] py-4">
              <span class="font-serif text-[17px]">{{ m.name }}</span>
              <span class="font-mono text-[13px] text-[#6b6358]">{{ m.price }}</span>
            </div>
          </div>
        </section>

        <section class="grid grid-cols-2 gap-10 border-t border-[#e2ddd3] py-12 md:grid-cols-4">
          <div v-for="s in stats" :key="s.label">
            <p class="text-[11px] uppercase tracking-[0.16em] text-[#8a8175]">{{ s.label }}</p>
            <p class="mt-2 font-serif text-[30px] leading-none">{{ s.value }}</p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const variant = computed(() => String(route.params.variant || 'a'))

const stats = [
  { label: '在售模型', value: '37' },
  { label: '今日请求', value: '326,295' },
  { label: '平均响应', value: '6.38s' },
  { label: '在线线路', value: '11 组' }
]

const models = [
  { name: 'gpt-6.3-astra', price: '$0.12', color: '#0b1220' },
  { name: 'claude-opus-5.6', price: '$1.00', color: '#d97757' },
  { name: 'gemini-4-neon', price: '$0.52', color: '#4285f4' },
  { name: 'deepseek-v4.1-flash', price: '$0.03', color: '#4d6bfe' },
  { name: 'qwen4-max', price: '$1.20', color: '#615ced' }
]
</script>

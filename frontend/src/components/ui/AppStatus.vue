<template>
  <span class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" :class="styleClass">
    <span class="h-1.5 w-1.5 rounded-full" :class="dotClass"></span>
    <slot>{{ label }}</slot>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ tone: 'pass' | 'warn' | 'fail' | 'idle'; label?: string }>(), {
  label: ''
})

const styleClass = computed(() => {
  switch (props.tone) {
    case 'pass':
      return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
    case 'warn':
      return 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
    case 'fail':
      return 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300'
    default:
      return 'bg-[var(--surface-sunken)] text-[var(--text-muted)]'
  }
})

const dotClass = computed(() => {
  switch (props.tone) {
    case 'pass':
      return 'bg-emerald-500'
    case 'warn':
      return 'bg-amber-500'
    case 'fail':
      return 'bg-red-500'
    default:
      return 'bg-gray-400'
  }
})
</script>

<template>
  <button
    :type="type"
    :disabled="disabled || loading"
    class="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
    :class="variantClass"
    @click="$emit('click', $event)"
  >
    <svg v-if="loading" class="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    </svg>
    <slot />
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    variant?: 'primary' | 'outline' | 'ghost' | 'danger'
    type?: 'button' | 'submit'
    disabled?: boolean
    loading?: boolean
  }>(),
  { variant: 'primary', type: 'button', disabled: false, loading: false }
)

defineEmits<{ (e: 'click', event: MouseEvent): void }>()

const variantClass = computed(() => {
  switch (props.variant) {
    case 'outline':
      return 'border border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface-sunken)]'
    case 'ghost':
      return 'text-[var(--text-muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--text)]'
    case 'danger':
      return 'bg-[var(--danger)] text-white hover:opacity-90'
    default:
      return 'bg-primary-600 text-white hover:bg-primary-700'
  }
})
</script>

<template>
  <div class="flex flex-col items-center justify-center gap-2 py-10 text-center">
    <p class="text-xs text-[var(--text-muted)]">{{ text }}</p>
    <slot />
  </div>
</template>

<script setup lang="ts">
defineProps<{ text: string }>()
</script>

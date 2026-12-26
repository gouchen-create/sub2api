<template>
  <section class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
    <div v-if="title || $slots.actions" class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 v-if="title" class="text-sm font-semibold text-[var(--text-strong)]">{{ title }}</h2>
      <div v-if="$slots.actions" class="flex items-center gap-2">
        <slot name="actions" />
      </div>
    </div>
    <slot />
  </section>
</template>

<script setup lang="ts">
defineProps<{ title?: string }>()
</script>

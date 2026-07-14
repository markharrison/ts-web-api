<script setup lang="ts">
import { Construction } from "lucide-vue-next";
defineProps<{ title: string }>();
</script>

<template>
  <section>
    <p class="eyebrow w-fit">Workspace</p>
    <h1 class="mt-4 text-4xl font-bold tracking-tight">{{ title }}</h1>
    <div class="empty-state mt-8">
      <Construction :size="34" />
      <h2 class="mt-4 text-lg font-semibold">Coming soon</h2>
      <p class="mt-2 text-sm text-muted">
        This area is ready for the next phase of Thor.
      </p>
    </div>
  </section>
</template>

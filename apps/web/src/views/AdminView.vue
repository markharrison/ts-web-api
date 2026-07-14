<script setup lang="ts">
import { Settings2 } from "lucide-vue-next";
</script>

<template>
  <section>
    <p class="eyebrow w-fit">Administrator</p>
    <h1 class="mt-4 text-4xl font-bold tracking-tight">Configuration</h1>
    <p class="mt-3 max-w-2xl text-muted">
      Manage Thor workspace settings and access policies.
    </p>
    <div class="empty-state mt-8">
      <Settings2 :size="34" />
      <h2 class="mt-4 text-lg font-semibold">Configuration center</h2>
      <p class="mt-2 text-sm text-muted">
        Administrative controls will be added in a future phase.
      </p>
    </div>
  </section>
</template>

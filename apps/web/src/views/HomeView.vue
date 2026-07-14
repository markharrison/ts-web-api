<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ArrowRight, CheckCircle2, KeyRound, Server } from "lucide-vue-next";

const apiMessage = ref("Connecting to the protected API…");
const apiReady = ref(false);

onMounted(async () => {
  try {
    const response = await fetch("/api/hello");
    if (!response.ok) throw new Error();
    const body = (await response.json()) as { message: string };
    apiMessage.value = body.message;
    apiReady.value = true;
  } catch {
    apiMessage.value = "Protected API unavailable";
  }
});
</script>

<template>
  <section>
    <div class="hero-panel">
      <div class="relative z-10 max-w-2xl">
        <span class="eyebrow"
          ><CheckCircle2 :size="15" /> Architecture online</span
        >
        <h1 class="mt-5 text-4xl font-bold tracking-tight sm:text-5xl">
          Hello World.
        </h1>
        <p class="mt-5 max-w-xl text-base leading-7 text-muted sm:text-lg">
          Your authenticated Thor workspace is ready. The web application, BFF,
          and internal API are connected through a secure boundary.
        </p>
        <div
          class="mt-8 flex items-center gap-2 text-sm font-semibold text-accent"
        >
          {{ apiMessage }} <ArrowRight v-if="apiReady" :size="17" />
        </div>
      </div>
    </div>

    <div class="mt-7 grid gap-5 md:grid-cols-2">
      <article class="info-card">
        <span class="card-icon"><KeyRound :size="21" /></span>
        <div>
          <h2 class="font-semibold">GitHub authenticated</h2>
          <p class="mt-1 text-sm leading-6 text-muted">
            Your identity is held in a secure server-side session.
          </p>
        </div>
      </article>
      <article class="info-card">
        <span class="card-icon"><Server :size="21" /></span>
        <div>
          <h2 class="font-semibold">API protected</h2>
          <p class="mt-1 text-sm leading-6 text-muted">
            Internal requests use short-lived, signed access tokens.
          </p>
        </div>
      </article>
    </div>
  </section>
</template>

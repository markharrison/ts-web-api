<script setup lang="ts">
import { Github, ShieldCheck } from "lucide-vue-next";
</script>

<template>
  <main class="login-page">
    <div class="login-glow login-glow-one" />
    <div class="login-glow login-glow-two" />
    <section class="login-card">
      <div class="brand-mark mx-auto mb-6 h-14 w-14">
        <ShieldCheck :size="29" />
      </div>
      <p
        class="mb-2 text-center text-xs font-semibold uppercase tracking-[0.24em] text-accent"
      >
        Secure workspace
      </p>
      <h1 class="text-center text-4xl font-bold tracking-tight">
        Welcome to Thor
      </h1>
      <p class="mx-auto mt-4 max-w-sm text-center leading-7 text-muted">
        Sign in with your GitHub account to access your workspace.
      </p>
      <a href="/auth/github" class="primary-button mt-9"
        ><Github :size="20" /> Sign in with GitHub</a
      >
      <p class="mt-7 text-center text-xs text-muted">
        Authentication is handled securely through GitHub OAuth.
      </p>
    </section>
  </main>
</template>

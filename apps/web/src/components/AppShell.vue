<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink, RouterView, useRouter } from "vue-router";
import {
  Activity,
  FolderKanban,
  Home,
  LogOut,
  Menu,
  MoonStar,
  Settings,
  Shield,
  X,
} from "lucide-vue-next";
import { useAuthStore } from "@/stores/auth";
import { useTheme } from "@/composables/useTheme";

const auth = useAuthStore();
const router = useRouter();
const { theme, cycleTheme } = useTheme();
const mobileOpen = ref(false);
const initials = computed(
  () => auth.user?.username.slice(0, 2).toUpperCase() ?? "TH",
);

async function signOut() {
  await auth.signOut();
  await router.push({ name: "login" });
}
</script>

<template>
  <div class="min-h-screen bg-background text-foreground">
    <button
      class="mobile-menu"
      aria-label="Open navigation"
      @click="mobileOpen = true"
    >
      <Menu :size="22" />
    </button>
    <div
      v-if="mobileOpen"
      class="fixed inset-0 z-30 bg-slate-950/60 backdrop-blur-sm lg:hidden"
      @click="mobileOpen = false"
    />

    <aside class="sidebar" :class="{ 'sidebar-open': mobileOpen }">
      <div
        class="flex h-16 items-center justify-between border-b border-border px-5"
      >
        <RouterLink
          to="/"
          class="flex items-center gap-3"
          @click="mobileOpen = false"
        >
          <span class="brand-mark"><Shield :size="21" /></span>
          <span class="text-lg font-bold tracking-wide">THOR</span>
        </RouterLink>
        <button
          class="icon-button lg:hidden"
          aria-label="Close navigation"
          @click="mobileOpen = false"
        >
          <X :size="20" />
        </button>
      </div>

      <nav class="flex-1 space-y-1 p-3" aria-label="Main navigation">
        <p class="nav-label">Workspace</p>
        <RouterLink class="nav-item" to="/" @click="mobileOpen = false"
          ><Home :size="19" /> Home</RouterLink
        >
        <RouterLink class="nav-item" to="/projects" @click="mobileOpen = false"
          ><FolderKanban :size="19" /> Projects</RouterLink
        >
        <RouterLink class="nav-item" to="/activity" @click="mobileOpen = false"
          ><Activity :size="19" /> Activity</RouterLink
        >
        <template v-if="auth.isAdmin">
          <p class="nav-label mt-7">Administration</p>
          <RouterLink class="nav-item" to="/admin" @click="mobileOpen = false"
            ><Settings :size="19" /> Configuration</RouterLink
          >
        </template>
      </nav>

      <div class="border-t border-border p-3">
        <div class="user-card">
          <img
            v-if="auth.user?.avatarUrl"
            :src="auth.user.avatarUrl"
            alt=""
            class="h-10 w-10 rounded-full object-cover ring-2 ring-accent/40"
          />
          <span v-else class="avatar-fallback">{{ initials }}</span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold">
              {{ auth.user?.username }}
            </p>
            <p class="text-xs text-muted">
              {{ auth.user?.role.toLowerCase() }}
            </p>
          </div>
          <button
            class="icon-button"
            aria-label="Sign out"
            title="Sign out"
            @click="signOut"
          >
            <LogOut :size="18" />
          </button>
        </div>
      </div>
    </aside>

    <main class="lg:pl-64">
      <header class="topbar">
        <div>
          <p
            class="text-xs font-semibold uppercase tracking-[0.18em] text-accent"
          >
            Thor workspace
          </p>
        </div>
        <button class="theme-button" @click="cycleTheme">
          <MoonStar :size="17" />
          <span class="capitalize">{{ theme }}</span>
        </button>
      </header>
      <div class="mx-auto max-w-7xl px-5 py-8 sm:px-8 lg:px-10 lg:py-12">
        <RouterView />
      </div>
    </main>
  </div>
</template>

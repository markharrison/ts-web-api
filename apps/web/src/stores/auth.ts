import { defineStore } from "pinia";

// VITE_AUTH_DEBUG=true enables verbose auth logging in the browser (disable in production)
const authLog =
  import.meta.env.VITE_AUTH_DEBUG === "true"
    ? (...args: unknown[]) => console.log("[auth]", ...args)
    : () => {};

export type Role = "USER" | "ADMIN";

export interface User {
  id: string;
  githubId: string;
  username: string;
  avatarUrl: string | null;
  role: Role;
}

export const useAuthStore = defineStore("auth", {
  state: () => ({
    user: null as User | null,
    initialized: false,
  }),
  getters: {
    isAuthenticated: (state) => Boolean(state.user),
    isAdmin: (state) => state.user?.role === "ADMIN",
  },
  actions: {
    async initialize() {
      if (this.initialized) {
        authLog("auth.initialize: already initialized, skipping");
        return;
      }
      authLog("auth.initialize: fetching /auth/me to check session");
      try {
        const response = await fetch("/auth/me", {
          credentials: "same-origin",
        });
        if (response.ok) {
          const body = (await response.json()) as { user: User };
          this.user = body.user;
          authLog(
            `auth.initialize: authenticated as username=${this.user.username} role=${this.user.role}`,
          );
        } else {
          authLog(
            `auth.initialize: not authenticated (HTTP ${response.status})`,
          );
          this.user = null;
        }
      } catch (err) {
        authLog("auth.initialize: fetch error", err);
        this.user = null;
      } finally {
        this.initialized = true;
        authLog("auth.initialize: complete");
      }
    },
    async signOut() {
      authLog(
        `auth.signOut: posting to /auth/signout for username=${this.user?.username ?? "unknown"}`,
      );
      await fetch("/auth/signout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      });
      authLog("auth.signOut: complete, clearing local user");
      this.user = null;
    },
  },
});

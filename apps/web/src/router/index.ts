import { createRouter, createWebHistory } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import AppShell from "@/components/AppShell.vue";
import HomeView from "@/views/HomeView.vue";
import PlaceholderView from "@/views/PlaceholderView.vue";
import AdminView from "@/views/AdminView.vue";
import LoginView from "@/views/LoginView.vue";

// VITE_AUTH_DEBUG=true enables verbose auth logging in the browser (disable in production)
const authLog =
  import.meta.env.VITE_AUTH_DEBUG === "true"
    ? (...args: unknown[]) => console.log("[auth]", ...args)
    : () => {};

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/login",
      name: "login",
      component: LoginView,
      meta: { public: true },
    },
    {
      path: "/",
      component: AppShell,
      children: [
        { path: "", name: "home", component: HomeView },
        {
          path: "projects",
          name: "projects",
          component: PlaceholderView,
          props: { title: "Projects" },
        },
        {
          path: "activity",
          name: "activity",
          component: PlaceholderView,
          props: { title: "Activity" },
        },
        {
          path: "admin",
          name: "admin",
          component: AdminView,
          meta: { admin: true },
        },
      ],
    },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  authLog(
    `router.beforeEach: navigating to "${String(to.name ?? to.path)}" (public=${Boolean(to.meta.public)} admin=${Boolean(to.meta.admin)})`,
  );

  if (!auth.initialized) {
    authLog(
      "router.beforeEach: auth not yet initialized, calling auth.initialize()",
    );
  }
  await auth.initialize();
  authLog(
    `router.beforeEach: auth initialized — isAuthenticated=${auth.isAuthenticated} isAdmin=${auth.isAdmin}`,
  );

  if (!to.meta.public && !auth.isAuthenticated) {
    authLog(
      `router.beforeEach: route requires auth, user not authenticated — redirecting to login`,
    );
    return { name: "login", query: { redirect: to.fullPath } };
  }
  if (to.name === "login" && auth.isAuthenticated) {
    authLog(
      "router.beforeEach: already authenticated, on login page — redirecting to home",
    );
    return { name: "home" };
  }
  if (to.meta.admin && !auth.isAdmin) {
    authLog(
      `router.beforeEach: route requires admin, user is not admin — redirecting to home`,
    );
    return { name: "home" };
  }

  authLog(
    `router.beforeEach: allowing navigation to "${String(to.name ?? to.path)}"`,
  );
  return true;
});

export default router;

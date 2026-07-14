import "dotenv/config";
import http from "node:http";
import path from "node:path";
import express from "express";
import passport from "passport";
import { configureAuth, resolveAuthenticatedUser } from "./auth.js";
import { waitForApi } from "./api-readiness.js";
import { createApiProxy } from "./proxy.js";

// AUTH_DEBUG=true enables verbose auth logging (disable in production)
function authDebugTimestamp(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const centiseconds = String(Math.floor(now.getMilliseconds() / 10)).padStart(
    2,
    "0",
  );
  return `${hh}:${mm}:${ss}.${centiseconds}`;
}

const authLog =
  process.env.AUTH_DEBUG === "true"
    ? (...args: unknown[]) =>
        console.log("[auth]", authDebugTimestamp(), ...args)
    : () => {};

const app = express();
const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 5173);

if (!process.env.SESSION_SECRET) {
  console.warn(
    "SESSION_SECRET is not set; using an insecure local development fallback",
  );
}
if (!process.env.INTERNAL_API_SECRET) {
  console.warn(
    "INTERNAL_API_SECRET is not set; proxied API calls will fail until configured",
  );
}

app.disable("x-powered-by");
app.set("trust proxy", production ? 1 : false);
app.use(express.json());
app.use(passport.initialize());
app.use("/auth", configureAuth());

app.use(
  "/api",
  async (req, res, next) => {
    try {
      const user = await resolveAuthenticatedUser(req, res);
      if (!user) {
        authLog(
          `API route guard: unauthenticated request to ${req.method} ${req.path} — rejecting 401`,
        );
        res.status(401).json({ error: "Unauthenticated" });
        return;
      }

      req.user = user;
      authLog(
        `API route guard: authenticated user username=${user.username}, forwarding to API proxy`,
      );
      next();
    } catch (error) {
      authLog("API route guard: failed resolving authenticated user", error);
      res.status(500).json({ error: "Failed to resolve session" });
    }
  },
  createApiProxy(),
);

async function start(): Promise<void> {
  await waitForApi();

  const server = http.createServer(app);

  if (production) {
    const distPath = path.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) =>
      res.sendFile(path.join(distPath, "index.html")),
    );
  } else {
    const { createServer } = await import("vite");
    const vite = await createServer({
      appType: "spa",
      server: { middlewareMode: true, hmr: { server } },
    });
    app.use(vite.middlewares);
  }

  server.listen(port, () => {
    console.log(`Thor web listening on http://localhost:${port}`);
  });
}

start().catch((error: unknown) => {
  console.error("Thor web failed to start", error);
  process.exitCode = 1;
});

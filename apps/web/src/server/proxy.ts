import type { RequestHandler } from "express";
import { createProxyMiddleware } from "http-proxy-middleware";
import jwt from "jsonwebtoken";

// AUTH_DEBUG=true enables verbose auth logging (disable in production)
const authLog =
  process.env.AUTH_DEBUG === "true"
    ? (...args: unknown[]) => console.log("[auth]", ...args)
    : () => {};

export function createApiProxy(): RequestHandler {
  const target = process.env.API_URL ?? "http://localhost:5174";
  authLog(`createApiProxy: API proxy target = ${target}`);

  const buildApiPath = (path: string): string => `/api${path}`;

  const rewritePath = (path: string): string => {
    const rewrittenPath = buildApiPath(path);
    authLog(
      `proxy pathRewrite: incomingPath=${path} rewrittenPath=${rewrittenPath}`,
    );
    return rewrittenPath;
  };

  return createProxyMiddleware({
    target,
    changeOrigin: true,
    pathRewrite: rewritePath,
    on: {
      proxyReq(proxyReq, req) {
        const incomingUrl = req.originalUrl ?? req.url;
        authLog(
          `proxy proxyReq: incomingUrl=${incomingUrl} forwardingTo=${target}${buildApiPath(req.url)}`,
        );
        if (!req.user) {
          authLog("proxy proxyReq: no user on request, skipping JWT injection");
          return;
        }
        const secret = process.env.INTERNAL_API_SECRET;
        if (!secret) throw new Error("INTERNAL_API_SECRET is required");
        const token = jwt.sign(
          { userId: req.user.id, role: req.user.role },
          secret,
          { algorithm: "HS256", expiresIn: "15m" },
        );
        authLog(
          `proxy proxyReq: signed JWT for userId=${req.user.id} role=${req.user.role}, setting Authorization header`,
        );
        proxyReq.setHeader("authorization", `Bearer ${token}`);
      },
    },
  });
}

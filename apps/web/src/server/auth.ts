import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import passport from "passport";
import { Strategy as GitHubStrategy, type Profile } from "passport-github2";
import type { SessionUser } from "../types/session.js";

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

function formatDurationHms(ms: number | null): string {
  if (ms == null || Number.isNaN(ms)) {
    return "unknown";
  }
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

function formatClockTime(ms: number | null): string {
  if (ms == null || Number.isNaN(ms)) {
    return "unknown";
  }
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

const authLog =
  process.env.AUTH_DEBUG === "true"
    ? (...args: unknown[]) =>
        console.log("[auth]", authDebugTimestamp(), ...args)
    : () => {};

const defaultApiUrl = "http://localhost:5174";
const production = process.env.NODE_ENV === "production";
const authCookieName = process.env.AUTH_COOKIE_NAME?.trim() || "thor.auth";
const oauthStateCookieName = "thor.oauth.state";
const githubOAuthScope =
  process.env.GITHUB_OAUTH_SCOPE?.trim() || "read:user user:email";
const githubOAuthScopeList = githubOAuthScope
  .split(/[\s,]+/)
  .map((scope) => scope.trim())
  .filter(Boolean);
const authCookieMaxAgeMs = Number(
  process.env.AUTH_COOKIE_MAX_AGE_MS ?? 8 * 60 * 60 * 1000,
);
const authCookieRefreshIntervalMs = Number(
  process.env.AUTH_COOKIE_REFRESH_INTERVAL_MS ??
    Math.min(authCookieMaxAgeMs, 60 * 60 * 1000),
);
const githubUserRevalidateIntervalMs = Number(
  process.env.AUTH_GITHUB_REVALIDATE_INTERVAL_MS ?? authCookieRefreshIntervalMs,
);
const sessionUserCacheTtlMs = Number(
  process.env.AUTH_USER_CACHE_TTL_MS ?? 10 * 60 * 1000,
);
const sessionUserCache = new Map<
  string,
  { user: SessionUser | false; expiresAt: number }
>();
const githubUserValidationCache = new Map<string, number>();

type AuthCookieClaims = {
  authenticated?: boolean;
  userId?: string;
  iat?: number;
  exp?: number;
};

function summarizeOAuthValue(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "missing";
  if (value.length <= 12) return value;
  return `${value.slice(0, 6)}...${value.slice(-4)} (len=${value.length})`;
}

function summarizeSecretToken(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    return "missing";
  }
  return `present(len=${value.length})`;
}

function getAuthTraceId(req: Request): string {
  const cookies = parseCookies(req);
  return cookies[oauthStateCookieName]?.slice(0, 8) ?? "no-trace";
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) {
    return {};
  }

  return header.split(";").reduce<Record<string, string>>((acc, part) => {
    const [name, ...valueParts] = part.trim().split("=");
    if (!name || valueParts.length === 0) {
      return acc;
    }
    acc[name] = decodeURIComponent(valueParts.join("="));
    return acc;
  }, {});
}

function authCookieSecret(): string {
  return process.env.SESSION_SECRET ?? "thor-local-development-only";
}

function setAuthCookie(res: Response, userId: string): void {
  const token = signAuthCookie(userId);
  res.cookie(authCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: production,
    maxAge: authCookieMaxAgeMs,
    path: "/",
  });
}

function signAuthCookie(userId: string): string {
  return jwt.sign({ authenticated: true, userId }, authCookieSecret(), {
    algorithm: "HS256",
    expiresIn: Math.max(1, Math.floor(authCookieMaxAgeMs / 1000)),
  });
}

function verifyAuthCookie(req: Request): AuthCookieClaims | null {
  const token = parseCookies(req)[authCookieName];
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, authCookieSecret());
    if (typeof decoded !== "object" || !decoded) {
      return null;
    }
    return decoded as AuthCookieClaims;
  } catch {
    return null;
  }
}

function apiBaseUrl(): string {
  return (process.env.API_URL ?? defaultApiUrl).replace(/\/$/, "");
}

function signInternalServiceToken(): string {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) {
    throw new Error("INTERNAL_API_SECRET is required");
  }
  return jwt.sign({ userId: "web-auth", role: "ADMIN" }, secret, {
    algorithm: "HS256",
    expiresIn: "5m",
  });
}

async function callInternalApi<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const token = signInternalServiceToken();
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `API ${path} failed status=${response.status} body=${body || "<empty>"}`,
    );
  }

  return (await response.json()) as T;
}

async function fetchAuthUserById(id: string): Promise<SessionUser | null> {
  try {
    const data = await callInternalApi<{ user: SessionUser }>(
      `/internal/auth/users/${encodeURIComponent(id)}`,
    );
    return data.user;
  } catch (error) {
    if (error instanceof Error && error.message.includes("status=404")) {
      return null;
    }
    throw error;
  }
}

async function upsertGithubUser(input: {
  githubId: string;
  username: string;
  avatarUrl: string | null;
  githubAccessToken?: string | null;
  githubRefreshToken?: string | null;
  githubTokenScopes?: string | null;
}): Promise<SessionUser> {
  const data = await callInternalApi<{ user: SessionUser }>(
    "/internal/auth/users/github-upsert",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  return data.user;
}

async function fetchGithubUserByUserId(userId: string): Promise<{
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
} | null> {
  let data: {
    github: {
      id: number;
      login: string;
      name: string | null;
      avatarUrl: string | null;
    };
  };

  try {
    data = await callInternalApi<{
      github: {
        id: number;
        login: string;
        name: string | null;
        avatarUrl: string | null;
      };
    }>(`/internal/auth/users/${encodeURIComponent(userId)}/github-user`);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("status=401") ||
        error.message.includes("status=404") ||
        error.message.includes("status=409"))
    ) {
      return null;
    }
    throw error;
  }

  if (!data.github) {
    return null;
  }

  return data.github;
}

function shouldRefreshAuthCookie(
  claims: AuthCookieClaims,
  now: number,
): boolean {
  const issuedAtMs = claims.iat ? claims.iat * 1000 : 0;
  if (!issuedAtMs) {
    return true;
  }
  return now - issuedAtMs >= authCookieRefreshIntervalMs;
}

function shouldRevalidateGithubUser(userId: string, now: number): boolean {
  const nextAllowedCheck = githubUserValidationCache.get(userId) ?? 0;
  return now >= nextAllowedCheck;
}

async function maybeRefreshAuthenticatedSession(
  req: Request,
  res: Response,
  user: SessionUser,
  claims: AuthCookieClaims,
): Promise<boolean> {
  const now = Date.now();
  const issuedAtMs = claims.iat ? claims.iat * 1000 : null;
  const expiresAtMs = claims.exp ? claims.exp * 1000 : null;
  const cookieAgeMs = issuedAtMs ? Math.max(0, now - issuedAtMs) : null;
  const cookieRemainingMs = expiresAtMs ? Math.max(0, expiresAtMs - now) : null;

  if (!shouldRefreshAuthCookie(claims, now)) {
    authLog(
      `/auth/session: renewal skipped userId=${user.id} age=${formatDurationHms(cookieAgeMs)} remaining=${formatDurationHms(cookieRemainingMs)} cookieExpiresAt=${formatClockTime(expiresAtMs)} refreshInterval=${formatDurationHms(authCookieRefreshIntervalMs)}`,
    );
    return true;
  }

  authLog(
    `/auth/session: renewal due userId=${user.id} age=${formatDurationHms(cookieAgeMs)} remaining=${formatDurationHms(cookieRemainingMs)} cookieExpiresAt=${formatClockTime(expiresAtMs)} refreshInterval=${formatDurationHms(authCookieRefreshIntervalMs)}`,
  );

  if (shouldRevalidateGithubUser(user.id, now)) {
    try {
      authLog(
        `/auth/session: revalidating GitHub identity before cookie renewal userId=${user.id}`,
      );
      const githubUser = await fetchGithubUserByUserId(user.id);
      if (!githubUser) {
        authLog(
          `/auth/session: GitHub identity no longer valid; clearing auth cookie userId=${user.id}`,
        );
        sessionUserCache.delete(user.id);
        githubUserValidationCache.delete(user.id);
        res.clearCookie(authCookieName, { path: "/" });
        return false;
      }
      githubUserValidationCache.set(
        user.id,
        now + githubUserRevalidateIntervalMs,
      );
      authLog(
        `/auth/session: GitHub identity revalidated userId=${user.id} login=${githubUser.login}`,
      );
    } catch (error) {
      authLog(
        `/auth/session: GitHub revalidation unavailable; keeping session userId=${user.id}`,
        error,
      );
    }
  }

  setAuthCookie(res, user.id);
  const renewedExpiresAtMs = now + authCookieMaxAgeMs;
  authLog(
    `/auth/session: sliding auth cookie renewed userId=${user.id} previousExpiresAt=${formatClockTime(expiresAtMs)} newExpiresAt=${formatClockTime(renewedExpiresAtMs)} maxAge=${formatDurationHms(authCookieMaxAgeMs)}`,
  );
  return true;
}

export async function resolveAuthenticatedUser(
  req: Request,
  res?: Response,
): Promise<SessionUser | null> {
  const claims = verifyAuthCookie(req);
  if (!claims?.authenticated || !claims.userId) {
    authLog(
      "/auth/session-cache: unauthenticated or missing userId in auth cookie",
    );
    return null;
  }

  const now = Date.now();
  const cached = sessionUserCache.get(claims.userId);
  if (cached && cached.expiresAt > now) {
    authLog(
      `/auth/session-cache: cache hit userId=${claims.userId} expiresAt=${formatClockTime(cached.expiresAt)}`,
    );
    const cachedUser = cached.user || null;
    if (cachedUser && res) {
      const sessionStillValid = await maybeRefreshAuthenticatedSession(
        req,
        res,
        cachedUser,
        claims,
      );
      if (!sessionStillValid) {
        return null;
      }
    }
    if (!cachedUser) {
      authLog(
        `/auth/session-cache: cached negative lookup userId=${claims.userId} (known missing user)`,
      );
    }
    return cachedUser;
  }

  if (cached) {
    authLog(
      `/auth/session-cache: cache expired userId=${claims.userId} expiredAt=${formatClockTime(cached.expiresAt)}; refreshing from API`,
    );
  } else {
    authLog(
      `/auth/session-cache: cache miss userId=${claims.userId}; fetching from API`,
    );
  }

  const user = await fetchAuthUserById(claims.userId);
  sessionUserCache.set(claims.userId, {
    user: user ?? false,
    expiresAt: now + sessionUserCacheTtlMs,
  });
  authLog(
    `/auth/session-cache: cached ${user ? "user" : "negative lookup"} userId=${claims.userId} ttl=${formatDurationHms(sessionUserCacheTtlMs)} expiresAt=${formatClockTime(now + sessionUserCacheTtlMs)}`,
  );

  if (user && res) {
    const sessionStillValid = await maybeRefreshAuthenticatedSession(
      req,
      res,
      user,
      claims,
    );
    if (!sessionStillValid) {
      return null;
    }
  }

  return user;
}

export function configureAuth(): Router {
  const router = Router();
  const clientID = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  const callbackURL = process.env.GITHUB_CALLBACK_URL?.trim();
  const githubUserProfileUrl =
    process.env.GITHUB_USER_PROFILE_URL ?? "https://api.github.com/user";
  const githubUserEmailsUrl = "https://api.github.com/user/emails";
  const missingOAuthVars = [
    ["GITHUB_CLIENT_ID", clientID],
    ["GITHUB_CLIENT_SECRET", clientSecret],
    ["GITHUB_CALLBACK_URL", callbackURL],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  const githubOAuthConfigured = missingOAuthVars.length === 0;

  authLog("configureAuth: initializing passport");
  authLog(
    `configureAuth: GitHub OAuth ${githubOAuthConfigured ? "configured" : "NOT configured"}`,
  );
  authLog(
    `configureAuth: callback URL = ${callbackURL ?? "<missing GITHUB_CALLBACK_URL>"}`,
  );
  authLog(`configureAuth: GitHub profile URL = ${githubUserProfileUrl}`);

  if (githubOAuthConfigured) {
    const githubClientID = clientID as string;
    const githubClientSecret = clientSecret as string;
    const githubCallbackURL = callbackURL as string;

    passport.use(
      new GitHubStrategy(
        {
          clientID: githubClientID,
          clientSecret: githubClientSecret,
          callbackURL: githubCallbackURL,
          passReqToCallback: true,
          userProfileURL: githubUserProfileUrl,
        },
        async (
          req: Request,
          accessToken: string,
          refreshToken: string,
          profile: Profile,
          done: (error: unknown, user?: SessionUser | false) => void,
        ) => {
          const traceId = getAuthTraceId(req);
          try {
            const username =
              profile.username ?? profile.displayName ?? `github-${profile.id}`;
            authLog(
              `[${traceId}] P5 strategy profile fetched id=${profile.id} username=${username}`,
            );
            authLog(
              `[${traceId}] P6 resolving user via API; role will come from database`,
            );
            authLog(
              `[${traceId}] P6 OAuth token handoff to API access=${summarizeSecretToken(accessToken)} refresh=${summarizeSecretToken(refreshToken)} scopes=${githubOAuthScope}`,
            );
            const user = await upsertGithubUser({
              githubId: profile.id,
              username,
              avatarUrl: profile.photos?.[0]?.value ?? null,
              githubAccessToken: accessToken || null,
              githubRefreshToken: refreshToken || null,
              githubTokenScopes: githubOAuthScope,
            });
            sessionUserCache.set(user.id, {
              user,
              expiresAt: Date.now() + sessionUserCacheTtlMs,
            });
            authLog(
              `[${traceId}] P6 user upserted id=${user.id} username=${user.username} role=${user.role}`,
            );
            done(null, user);
          } catch (error) {
            authLog(`[${traceId}] P6 strategy error during user upsert`, error);
            done(error);
          }
        },
      ),
    );

    // CSRF protection via the OAuth `state` parameter. passport-github2 is too
    // old to support passport's built-in `state: true`, so we do it ourselves:
    // generate a random one-time value, store it in a short-lived cookie, hand it to
    // GitHub, and require GitHub to echo the same value back on the callback.
    router.get("/github", (req, res, next) => {
      const state = crypto.randomBytes(16).toString("hex");
      const traceId = crypto.randomBytes(4).toString("hex");
      const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
      authorizeUrl.search = new URLSearchParams({
        response_type: "code",
        redirect_uri: githubCallbackURL,
        scope: githubOAuthScope,
        state,
        client_id: githubClientID,
      }).toString();
      authLog(
        `[${traceId}] P1 /auth/github initiating OAuth flow CSRF state=${state}`,
      );
      authLog(
        `[${traceId}] P1 redirect authorize URL ${authorizeUrl.toString()}`,
      );
      res.cookie(oauthStateCookieName, `${traceId}:${state}`, {
        httpOnly: true,
        sameSite: "lax",
        secure: production,
        maxAge: 10 * 60 * 1000,
        path: "/",
      });
      passport.authenticate("github", {
        scope: githubOAuthScopeList,
        state,
        session: false,
      })(req, res, next);
    });

    router.get("/github/callback", (req, res, next) => {
      const stateCookie = parseCookies(req)[oauthStateCookieName];
      const [traceId = "no-trace", expectedState] =
        stateCookie?.split(":") ?? [];
      authLog(`[${traceId}] P2 /auth/github/callback received callback`);
      const host = req.get("host") ?? "localhost:5173";
      const callbackFullUrl = `${req.protocol}://${host}${req.originalUrl}`;
      authLog(`[${traceId}] P2 callback full URL ${callbackFullUrl}`);
      const receivedCode =
        typeof req.query.code === "string" ? req.query.code : undefined;
      const receivedState =
        typeof req.query.state === "string" ? req.query.state : undefined;
      authLog(
        `[${traceId}] P2 callback params code=${summarizeOAuthValue(receivedCode)} state=${summarizeOAuthValue(receivedState)} expectedState=${summarizeOAuthValue(expectedState)}`,
      );
      res.clearCookie(oauthStateCookieName, { path: "/" });

      if (!expectedState || receivedState !== expectedState) {
        authLog(
          `[${traceId}] P3 CSRF state mismatch expected=${expectedState} received=${receivedState}`,
        );
        console.warn("GitHub OAuth state mismatch (possible CSRF); rejecting");
        return res.redirect("/login?error=oauth_state");
      }

      authLog(`[${traceId}] P3 CSRF state OK`);
      authLog(`[${traceId}] P4 calling passport.authenticate`);
      authLog(`[${traceId}] P4 callback URL ${callbackFullUrl}`);
      authLog(
        `[${traceId}] P4 GitHub profile request URL ${githubUserProfileUrl}`,
      );
      authLog(
        `[${traceId}] P4 GitHub emails request URL ${githubUserEmailsUrl} (scope=${githubOAuthScope})`,
      );
      passport.authenticate(
        "github",
        (error: unknown, user: SessionUser | false, info: unknown) => {
          if (error) {
            authLog(`[${traceId}] P4 passport.authenticate error`, error);
            console.error("GitHub OAuth callback error:", error);
            return res.redirect("/login?error=oauth");
          }
          if (!user) {
            authLog(
              `[${traceId}] P4 no user returned from passport.authenticate`,
              info,
            );
            console.warn("GitHub OAuth callback: no user returned", info);
            return res.redirect("/login?error=oauth");
          }
          authLog(`[${traceId}] P7 issuing auth cookie and redirecting to /`);
          setAuthCookie(res, user.id);
          githubUserValidationCache.set(
            user.id,
            Date.now() + githubUserRevalidateIntervalMs,
          );
          return res.redirect("/");
        },
      )(req, res, next);
    });
  } else {
    const missingVarsText = missingOAuthVars.join(", ");
    authLog(
      `configureAuth: GitHub OAuth not configured; missing ${missingVarsText}; /auth/github routes will return 503`,
    );
    router.get(["/github", "/github/callback"], (_req, res) => {
      res.status(503).json({
        error: `GitHub OAuth is not configured. Missing required env var(s): ${missingVarsText}`,
      });
    });
  }

  router.get("/me", async (req, res) => {
    try {
      const user = await resolveAuthenticatedUser(req, res);
      if (!user) {
        authLog("/auth/me: request is not authenticated");
        res.clearCookie(authCookieName, { path: "/" });
        res.status(401).json({ error: "Unauthenticated" });
        return;
      }
      authLog(
        `/auth/me: returning authenticated user username=${user.username} role=${user.role}`,
      );
      res.json({ user });
    } catch (error) {
      authLog("/auth/me: failed to resolve authenticated user", error);
      res.status(500).json({ error: "Failed to resolve session" });
    }
  });

  router.get("/github/user", async (req, res) => {
    try {
      const user = await resolveAuthenticatedUser(req, res);
      if (!user) {
        authLog("/auth/github/user: unauthenticated request");
        res.status(401).json({ error: "Unauthenticated" });
        return;
      }

      authLog(
        `/auth/github/user: resolving GitHub /user through internal API for userId=${user.id}`,
      );

      const githubUser = await fetchGithubUserByUserId(user.id);

      if (!githubUser) {
        authLog(
          `/auth/github/user: no stored GitHub token for userId=${user.id}; sign-in refresh required`,
        );
        res.status(409).json({
          error:
            "No GitHub token is persisted for this user. Sign out and sign in again.",
        });
        return;
      }

      authLog(
        `/auth/github/user: GitHub lookup succeeded for userId=${user.id} login=${githubUser.login}`,
      );

      res.json({
        github: {
          id: githubUser.id,
          login: githubUser.login,
          name: githubUser.name,
          avatarUrl: githubUser.avatarUrl,
        },
      });
    } catch (error) {
      authLog("/auth/github/user: GitHub lookup failed", error);
      res.status(502).json({
        error: "Failed to call GitHub API as authenticated user",
        details: error instanceof Error ? error.message : String(error),
      });
    }
  });

  router.post("/signout", (req, res) => {
    const claims = verifyAuthCookie(req);
    authLog(
      `/auth/signout: signing out user id=${claims?.userId ?? "unknown"}`,
    );
    if (claims?.userId) {
      sessionUserCache.delete(claims.userId);
      githubUserValidationCache.delete(claims.userId);
    }
    res.clearCookie(authCookieName, { path: "/" });
    res.clearCookie(oauthStateCookieName, { path: "/" });
    res.status(204).end();
  });

  return router;
}

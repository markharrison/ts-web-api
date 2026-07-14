import "dotenv/config";
import crypto from "node:crypto";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@prisma/client";
import { apiReference } from "@scalar/express-api-reference";
import express from "express";
import jwt from "jsonwebtoken";
import { requireInternalAuth } from "./middleware/auth.js";

const app = express();
const prisma = new PrismaClient({
  adapter: new PrismaBetterSqlite3({
    url: process.env.DATABASE_URL ?? "file:./dev.db",
  }),
});
const port = Number(process.env.PORT ?? 5174);
const docsEnabled = process.env.API_DOCS_ENABLED === "true";
const docsAvailable = docsEnabled;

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
        console.log("[api-auth]", authDebugTimestamp(), ...args)
    : () => {};

const userPublicSelect = {
  id: true,
  githubId: true,
  username: true,
  avatarUrl: true,
  role: true,
  createdAt: true,
} as const;

function getGithubTokenEncryptionKey(): Buffer {
  const configured = process.env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return Buffer.from(configured, "hex");
    }
    return crypto.createHash("sha256").update(configured).digest();
  }

  const fallbackSource =
    process.env.INTERNAL_API_SECRET ?? "thor-local-development-only";
  return crypto.createHash("sha256").update(fallbackSource).digest();
}

function encryptGithubToken(plainText: string): string {
  const key = getGithubTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plainText, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${encrypted.toString("base64url")}:${authTag.toString("base64url")}`;
}

function decryptGithubToken(cipherText: string): string {
  const parts = cipherText.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted GitHub token format");
  }

  const ivPart = parts[1];
  const encryptedPart = parts[2];
  const authTagPart = parts[3];
  if (!ivPart || !encryptedPart || !authTagPart) {
    throw new Error("Invalid encrypted GitHub token payload");
  }

  const key = getGithubTokenEncryptionKey();
  const iv = Buffer.from(ivPart, "base64url");
  const encrypted = Buffer.from(encryptedPart, "base64url");
  const authTag = Buffer.from(authTagPart, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

function githubOAuthClientId(): string {
  const value = process.env.GITHUB_CLIENT_ID?.trim();
  if (!value) {
    throw new Error("GITHUB_CLIENT_ID is required for refresh flow");
  }
  return value;
}

function githubOAuthClientSecret(): string {
  const value = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!value) {
    throw new Error("GITHUB_CLIENT_SECRET is required for refresh flow");
  }
  return value;
}

async function fetchGithubUser(accessToken: string): Promise<{
  ok: boolean;
  status: number;
  body: string;
  user?: {
    id: number;
    login: string;
    name: string | null;
    avatar_url: string | null;
  };
}> {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/vnd.github+json",
      "user-agent": "thor-api-internal-auth",
      "x-github-api-version": "2022-11-28",
    },
  });

  if (!response.ok) {
    const body = await response.text();
    return { ok: false, status: response.status, body };
  }

  const user = (await response.json()) as {
    id: number;
    login: string;
    name: string | null;
    avatar_url: string | null;
  };
  return { ok: true, status: response.status, body: "", user };
}

async function refreshGithubAccessToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string | null;
  scopes: string | null;
}> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "thor-api-internal-auth",
    },
    body: JSON.stringify({
      client_id: githubOAuthClientId(),
      client_secret: githubOAuthClientSecret(),
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  const payload = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !payload.access_token) {
    const details = payload.error_description ?? payload.error ?? "unknown";
    throw new Error(
      `GitHub token refresh failed status=${response.status} details=${details}`,
    );
  }

  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    scopes: payload.scope ?? null,
  };
}

app.disable("x-powered-by");
app.use(express.json());

const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Thor API",
    version: "0.1.0",
    description:
      "Thor internal API for readiness checks, protected app routes, and auth-user persistence.",
  },
  servers: [{ url: `http://localhost:${port}` }],
  tags: [
    { name: "Health" },
    { name: "Public" },
    { name: "Protected" },
    { name: "InternalAuth" },
    { name: "Docs" },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
      },
    },
  },
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "Liveness probe",
        responses: {
          "200": {
            description: "API process is alive",
          },
        },
      },
    },
    "/ready": {
      get: {
        tags: ["Health"],
        summary: "Readiness probe",
        responses: {
          "200": {
            description: "Configuration and database checks passed",
          },
          "503": {
            description: "One or more readiness checks failed",
          },
        },
      },
    },
    "/api/hello": {
      get: {
        tags: ["Protected"],
        summary: "Protected hello route",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "Authenticated hello payload",
          },
          "401": {
            description: "Missing or invalid bearer token",
          },
        },
      },
    },
    "/internal/auth/users/{id}": {
      get: {
        tags: ["InternalAuth"],
        summary: "Fetch user by internal ID",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "User found",
          },
          "400": {
            description: "Invalid ID",
          },
          "404": {
            description: "User not found",
          },
          "401": {
            description: "Missing or invalid bearer token",
          },
        },
      },
    },
    "/internal/auth/users/{id}/github-user": {
      get: {
        tags: ["InternalAuth"],
        summary: "Call GitHub /user as the stored OAuth user",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "GitHub user payload returned",
          },
          "409": {
            description: "No stored GitHub token for user",
          },
          "404": {
            description: "User not found",
          },
          "401": {
            description: "Missing or invalid bearer token",
          },
        },
      },
    },
    "/internal/auth/users/github-upsert": {
      post: {
        tags: ["InternalAuth"],
        summary: "Create or update user by GitHub ID",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["githubId", "username"],
                properties: {
                  githubId: { type: "string" },
                  username: { type: "string" },
                  avatarUrl: {
                    type: "string",
                    nullable: true,
                  },
                  githubAccessToken: {
                    type: "string",
                    nullable: true,
                  },
                  githubRefreshToken: {
                    type: "string",
                    nullable: true,
                  },
                  githubTokenScopes: {
                    type: "string",
                    nullable: true,
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "User upserted",
          },
          "400": {
            description: "githubId or username is missing",
          },
          "401": {
            description: "Missing or invalid bearer token",
          },
        },
      },
    },
    "/openapi.json": {
      get: {
        tags: ["Docs"],
        summary: "Generated OpenAPI document",
        responses: {
          "200": {
            description: "OpenAPI spec (when API_DOCS_ENABLED=true)",
          },
          "404": {
            description: "Not available",
          },
        },
      },
    },
    "/docs": {
      get: {
        tags: ["Docs"],
        summary: "Scalar API reference UI",
        responses: {
          "200": {
            description: "Scalar UI HTML (when API_DOCS_ENABLED=true)",
          },
          "404": {
            description: "Not available",
          },
        },
      },
    },
    "/docs/auth/token": {
      get: {
        tags: ["Docs"],
        summary: "Generate a short-lived dev token for docs testing",
        parameters: [
          {
            name: "userId",
            in: "query",
            required: false,
            schema: { type: "string" },
          },
          {
            name: "role",
            in: "query",
            required: false,
            schema: {
              type: "string",
              enum: ["USER", "ADMIN"],
            },
          },
        ],
        responses: {
          "200": {
            description: "Generated bearer token payload",
          },
          "400": {
            description: "Invalid role value",
          },
          "503": {
            description: "INTERNAL_API_SECRET not configured",
          },
          "404": {
            description: "Not available",
          },
        },
      },
    },
  },
};

if (docsAvailable) {
  app.get("/", (_req, res) => {
    res.redirect("/docs");
  });

  app.get("/openapi.json", (_req, res) => {
    res.json(openApiDocument);
  });

  app.get("/docs/auth/token", (req, res) => {
    const secret = process.env.INTERNAL_API_SECRET;
    if (!secret) {
      res.status(503).json({
        error: "INTERNAL_API_SECRET is required to generate docs tokens",
      });
      return;
    }

    const userIdParam = req.query.userId;
    const userId =
      typeof userIdParam === "string" && userIdParam.trim()
        ? userIdParam.trim()
        : "docs-user";

    const roleParam = req.query.role;
    const requestedRole =
      typeof roleParam === "string" ? roleParam.trim().toUpperCase() : "USER";
    if (requestedRole !== "USER" && requestedRole !== "ADMIN") {
      res.status(400).json({ error: "role must be USER or ADMIN" });
      return;
    }

    const token = jwt.sign(
      { userId, role: requestedRole as "USER" | "ADMIN" },
      secret,
      {
        algorithm: "HS256",
        expiresIn: "10m",
      },
    );

    res.json({
      token,
      authorization: `Bearer ${token}`,
      claims: {
        userId,
        role: requestedRole,
      },
      expiresIn: "10m",
    });
  });

  app.use(
    "/docs",
    apiReference({
      title: "Thor API Reference",
      theme: "kepler",
      spec: {
        url: "/openapi.json",
      },
      defaultHttpClient: {
        targetKey: "js",
        clientKey: "fetch",
      },
    }),
  );
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/internal/auth/users/:id", requireInternalAuth, async (req, res) => {
  try {
    const idParam = req.params.id;
    const id = Array.isArray(idParam) ? idParam[0] : idParam;
    if (!id) {
      res.status(400).json({ error: "id is required" });
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id },
      select: userPublicSelect,
    });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ user });
  } catch {
    res.status(500).json({ error: "Failed to fetch user" });
  }
});

app.get(
  "/internal/auth/users/:id/github-user",
  requireInternalAuth,
  async (req, res) => {
    try {
      const idParam = req.params.id;
      const id = Array.isArray(idParam) ? idParam[0] : idParam;
      if (!id) {
        res.status(400).json({ error: "id is required" });
        return;
      }
      authLog(`github-user: lookup requested for userId=${id}`);
      const user = await prisma.user.findUnique({
        where: { id },
      });
      if (!user) {
        authLog(`github-user: user not found userId=${id}`);
        res.status(404).json({ error: "User not found" });
        return;
      }
      const tokenUser = user as {
        githubAccessTokenEncrypted?: string | null;
        githubRefreshTokenEncrypted?: string | null;
        githubTokenScopes?: string | null;
      };
      const encryptedToken = tokenUser.githubAccessTokenEncrypted;
      if (!encryptedToken) {
        authLog(`github-user: no stored access token userId=${id}`);
        res.status(409).json({ error: "No GitHub token stored for user" });
        return;
      }

      let accessToken = decryptGithubToken(encryptedToken);
      authLog(`github-user: access token decrypted in API for userId=${id}`);

      let githubResult = await fetchGithubUser(accessToken);

      if (!githubResult.ok) {
        authLog(
          `github-user: GitHub /user failed userId=${id} status=${githubResult.status}; attempting refresh if available`,
        );

        const encryptedRefresh = tokenUser.githubRefreshTokenEncrypted;
        if (!encryptedRefresh) {
          const identityInvalid =
            githubResult.status === 401 || githubResult.status === 404;
          if (identityInvalid) {
            res.status(githubResult.status).json({
              error: "GitHub identity is no longer valid",
              details: githubResult.body || "<empty>",
            });
            return;
          }
          res.status(502).json({
            error: "GitHub user lookup failed and no refresh token is stored",
            status: githubResult.status,
            details: githubResult.body || "<empty>",
          });
          return;
        }

        const refreshToken = decryptGithubToken(encryptedRefresh);
        const refreshed = await refreshGithubAccessToken(refreshToken);

        await prisma.user.update({
          where: { id },
          data: {
            githubAccessTokenEncrypted: encryptGithubToken(
              refreshed.accessToken,
            ),
            githubRefreshTokenEncrypted: refreshed.refreshToken
              ? encryptGithubToken(refreshed.refreshToken)
              : tokenUser.githubRefreshTokenEncrypted,
            githubTokenScopes: refreshed.scopes ?? tokenUser.githubTokenScopes,
            githubTokenUpdatedAt: new Date(),
          },
        });

        authLog(
          `github-user: token refresh succeeded userId=${id}; retrying GitHub /user`,
        );
        accessToken = refreshed.accessToken;
        githubResult = await fetchGithubUser(accessToken);
      }

      if (!githubResult.ok || !githubResult.user) {
        authLog(
          `github-user: GitHub /user failed after refresh/retry userId=${id} status=${githubResult.status}`,
        );
        if (githubResult.status === 401 || githubResult.status === 404) {
          res.status(githubResult.status).json({
            error: "GitHub identity is no longer valid",
            details: githubResult.body || "<empty>",
          });
          return;
        }
        res.status(502).json({
          error: "GitHub user lookup failed",
          status: githubResult.status,
          details: githubResult.body || "<empty>",
        });
        return;
      }

      const githubUser = githubResult.user;

      authLog(
        `github-user: GitHub /user success userId=${id} login=${githubUser.login}`,
      );
      res.json({
        github: {
          id: githubUser.id,
          login: githubUser.login,
          name: githubUser.name,
          avatarUrl: githubUser.avatar_url,
        },
      });
    } catch {
      authLog("github-user: unexpected failure", req.params.id);
      res.status(500).json({ error: "Failed to fetch GitHub user" });
    }
  },
);

app.post(
  "/internal/auth/users/github-upsert",
  requireInternalAuth,
  async (req, res) => {
    const payload = req.body as
      | {
          githubId?: unknown;
          username?: unknown;
          avatarUrl?: unknown;
          githubAccessToken?: unknown;
          githubRefreshToken?: unknown;
          githubTokenScopes?: unknown;
        }
      | undefined;

    const githubId =
      typeof payload?.githubId === "string" ? payload.githubId.trim() : "";
    const username =
      typeof payload?.username === "string" ? payload.username.trim() : "";
    const avatarUrl =
      typeof payload?.avatarUrl === "string" ? payload.avatarUrl : null;
    const githubAccessToken =
      typeof payload?.githubAccessToken === "string"
        ? payload.githubAccessToken
        : null;
    const githubRefreshToken =
      typeof payload?.githubRefreshToken === "string"
        ? payload.githubRefreshToken
        : null;
    const githubTokenScopes =
      typeof payload?.githubTokenScopes === "string"
        ? payload.githubTokenScopes
        : null;

    if (!githubId || !username) {
      res.status(400).json({ error: "githubId and username are required" });
      return;
    }

    authLog(
      `github-upsert[received-oauth-payload]: githubId=${githubId} username=${username} accessToken=${githubAccessToken ? "present" : "missing"} refreshToken=${githubRefreshToken ? "present" : "missing"} scopes=${githubTokenScopes ?? "<none>"}`,
    );

    try {
      const existingUser = (await prisma.user.findUnique({
        where: { githubId },
      })) as {
        githubAccessTokenEncrypted?: string | null;
        githubRefreshTokenEncrypted?: string | null;
        githubTokenUpdatedAt?: Date | null;
      } | null;

      const user = existingUser
        ? await prisma.user.update({
            where: { githubId },
            data: {
              username,
              avatarUrl,
              githubAccessTokenEncrypted: githubAccessToken
                ? encryptGithubToken(githubAccessToken)
                : existingUser.githubAccessTokenEncrypted,
              githubRefreshTokenEncrypted: githubRefreshToken
                ? encryptGithubToken(githubRefreshToken)
                : existingUser.githubRefreshTokenEncrypted,
              githubTokenScopes,
              githubTokenUpdatedAt: githubAccessToken
                ? new Date()
                : existingUser.githubTokenUpdatedAt,
            },
            select: userPublicSelect,
          })
        : await prisma.user.create({
            data: {
              githubId,
              username,
              avatarUrl,
              role: "USER",
              githubAccessTokenEncrypted: githubAccessToken
                ? encryptGithubToken(githubAccessToken)
                : null,
              githubRefreshTokenEncrypted: githubRefreshToken
                ? encryptGithubToken(githubRefreshToken)
                : null,
              githubTokenScopes,
              githubTokenUpdatedAt: githubAccessToken ? new Date() : null,
            },
            select: userPublicSelect,
          });
      authLog(
        `github-upsert[persisted-user-record]: userId=${user.id} role=${user.role} wroteAccessToken=${githubAccessToken ? "yes" : "no"} wroteRefreshToken=${githubRefreshToken ? "yes" : "no"}`,
      );
      res.json({ user });
    } catch {
      authLog("github-upsert: failed", githubId);
      res.status(500).json({ error: "Failed to upsert user" });
    }
  },
);

app.get("/ready", async (_req, res) => {
  const checks = {
    configuration: process.env.INTERNAL_API_SECRET ? "ok" : "unavailable",
    database: "unavailable",
  };

  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = "ok";
  } catch {
    // The response deliberately omits internal connection details.
  }

  const ready = Object.values(checks).every((status) => status === "ok");
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    checks,
  });
});

app.get("/api/hello", requireInternalAuth, (req, res) => {
  res.json({
    message: "Hello World",
    user: req.user,
  });
});

app.use("/api", requireInternalAuth, (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

const server = app.listen(port, () => {
  console.log(`Thor API listening on http://localhost:${port}`);
});

async function shutdown(): Promise<void> {
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

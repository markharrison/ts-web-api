import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";

// AUTH_DEBUG=true enables verbose auth logging (disable in production)
const authLog =
  process.env.AUTH_DEBUG === "true"
    ? (...args: unknown[]) => console.log("[auth]", ...args)
    : () => {};

interface InternalClaims extends JwtPayload {
  userId: string;
  role: "USER" | "ADMIN";
}

export function requireInternalAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  authLog(
    `requireInternalAuth: ${req.method} ${req.path} — checking Authorization header`,
  );
  const header = req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const secret = process.env.INTERNAL_API_SECRET;

  if (!token || !secret) {
    authLog(
      `requireInternalAuth: missing ${!token ? "token" : "secret"} — rejecting 401`,
    );
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    authLog("requireInternalAuth: verifying JWT");
    const claims = jwt.verify(token, secret, {
      algorithms: ["HS256"],
    }) as InternalClaims;
    if (!claims.userId || !["USER", "ADMIN"].includes(claims.role)) {
      throw new Error("Invalid claims");
    }
    authLog(
      `requireInternalAuth: JWT valid — userId=${claims.userId} role=${claims.role}`,
    );
    req.user = { userId: claims.userId, role: claims.role };
    next();
  } catch (err) {
    authLog(
      "requireInternalAuth: JWT verification failed —",
      err instanceof Error ? err.message : err,
    );
    res.status(401).json({ error: "Unauthorized" });
  }
}

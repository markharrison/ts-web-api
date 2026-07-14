# Spec: Thor MVP

## TL;DR

Monorepo with apps/web (Vue 3 + Vite + Express BFF) and apps/api (Express API). GitHub OAuth happens on the web server, then browser auth state is carried in a signed cookie. Web-to-API calls are protected with short-lived internal JWTs. SQLite + Prisma is the local database. UI ships with dark, light, and ocean themes.

This plan is code-authoritative and reflects current runtime behavior.

## Implemented Architecture

1. Monorepo

- Root npm workspaces: apps/\*
- Shared TypeScript base config at tsconfig.base.json
- Root dev script runs both services concurrently

2. Web app (apps/web)

- Express server hosts auth routes and API proxy
- In development, Vite runs in middleware mode inside the same Express process (port 5173)
- In production, Express serves the built SPA from dist
- Before startup completes, web waits for API readiness using GET /ready polling

3. API app (apps/api)

- Express API on port 5174 by default
- Internal auth middleware validates HS256 JWTs signed with INTERNAL_API_SECRET
- Prisma client is used for user reads/writes
- Health endpoint GET /health returns { status: "ok" }
- Readiness endpoint GET /ready checks configuration and database connectivity
- Optional API docs are served by the API app itself using Scalar at GET /docs
- Docs/OpenAPI endpoints are disabled by default and enabled when API_DOCS_ENABLED=true
- When docs are enabled, API root GET / redirects to /docs

4. Database

- Prisma datasource provider is sqlite (DATABASE_URL)
- User model fields: id, githubId, username, avatarUrl, role, githubAccessTokenEncrypted, githubRefreshTokenEncrypted, githubTokenScopes, githubTokenUpdatedAt, createdAt
- Role enum: USER, ADMIN

5. Database Schema (Prisma)

- Source of truth: apps/api/prisma/schema.prisma
- Migration history: apps/api/prisma/migrations
- Model: User
  - id: String, primary key, default cuid()
  - githubId: String, unique
  - username: String, required
  - avatarUrl: String, nullable
  - role: Role enum, default USER
  - githubAccessTokenEncrypted: String, nullable (encrypted at rest)
  - githubRefreshTokenEncrypted: String, nullable (encrypted at rest)
  - githubTokenScopes: String, nullable
  - githubTokenUpdatedAt: DateTime, nullable
  - createdAt: DateTime, default now()
- Enum: Role = USER | ADMIN
- Current identity key for GitHub login/upsert is githubId

## Authentication and Authorization

See [auth.md](../auth.md) for the authoritative authentication flow and behavior.

Extra implementation note:

- Unknown /api routes return 404 from the API service after auth middleware evaluation.

## API Documentation (Current)

1. Web server APIs (apps/web, default http://localhost:5173)

- GET /auth/me
  - Auth: signed auth cookie (thor.auth)
  - Behavior: validates signed auth cookie, renews it on active use when renewal interval is reached, and may force reauth if periodic GitHub revalidation fails
  - 200: { user }
  - 401: unauthenticated
- GET /auth/github
  - Auth: none
  - Behavior: starts GitHub OAuth flow and sets short-lived CSRF state cookie (or 503 if OAuth env config is missing)
- GET /auth/github/callback
  - Auth: none
  - Behavior: validates callback state against CSRF cookie, captures OAuth access/refresh token data from GitHub, persists encrypted token material via internal auth API, issues thor.auth cookie, redirects to / (or redirects to /login?error=...)
- GET /auth/github/user
  - Auth: signed auth cookie (thor.auth)
  - 200: { github } from live GitHub /user call executed under logged-in user OAuth token
  - 401: unauthenticated
  - 409: no persisted GitHub token for this user yet
- POST /auth/signout
  - Auth: signed auth cookie (best-effort signout even if already signed out)
  - 204: signed out, auth cookies cleared
- /api/\* (BFF proxy entry)
  - Auth: requires valid thor.auth cookie on web server
  - Behavior: web server validates signed auth cookie, renews it on active use when renewal interval is reached, may revalidate GitHub identity periodically, then mints internal JWT and forwards to API service
  - 401: if auth cookie is missing/invalid or user cannot be resolved

2. API service APIs (apps/api, default http://localhost:5174)

- GET /health
  - Auth: none
  - 200: { status: "ok" }
- GET /ready
  - Auth: none
  - 200: { status: "ready", checks }
  - 503: { status: "not_ready", checks }
- GET /api/hello
  - Auth: Bearer JWT signed with INTERNAL_API_SECRET
  - 200: { message: "Hello World", user }
  - 401: missing/invalid token
- GET /internal/auth/users/:id
  - Auth: internal Bearer JWT
  - 200: { user }
  - 400: id missing
  - 404: user not found
- POST /internal/auth/users/github-upsert
  - Auth: internal Bearer JWT
  - Body: { githubId, username, avatarUrl, githubAccessToken?, githubRefreshToken?, githubTokenScopes? }
  - 200: { user }
  - 400: githubId/username missing
- GET /internal/auth/users/:id/github-user
  - Auth: internal Bearer JWT
  - 200: { github } from live GitHub /user call executed by API under stored user token
  - Behavior: if GitHub /user fails with stale access token and refresh token exists, API refreshes token and retries once
  - 409: no stored GitHub token for user
  - 404: user not found
- GET /openapi.json
  - Auth: none
  - Availability: when API_DOCS_ENABLED=true
  - 200: generated OpenAPI document
- GET /docs
  - Auth: none
  - Availability: when API_DOCS_ENABLED=true
  - 200: Scalar API reference UI
- GET /docs/auth/token
  - Auth: none
  - Availability: when API_DOCS_ENABLED=true
  - Query (optional): userId, role=USER|ADMIN
  - 200: short-lived test bearer token payload for docs testing (for protected routes such as /api/hello)
  - 400: invalid role
  - 503: INTERNAL_API_SECRET missing
- GET /
  - Auth: none
  - Availability: when API_DOCS_ENABLED=true
  - 302: redirects to /docs
- /api/\* fallback
  - Auth: internal Bearer JWT
  - 404: { error: "Not found" } for unmatched API routes

3. Trust boundaries

- Browser -> Web: signed auth cookie (thor.auth) and short-lived OAuth state cookie during login flow
- Web -> API: short-lived HS256 JWT auth (Authorization: Bearer <token>)
- API -> GitHub API: bearer access token (stored encrypted at rest in DB, decrypted only inside API)

Idle session behavior:

- AUTH_COOKIE_MAX_AGE_MS is the idle timeout window, not a hard absolute session cap.
- If the app is used before that idle window elapses, web renews the auth cookie.
- If the app is not used for the full idle window, the next request is unauthenticated and the user is sent back through login.
- Cookie renewal is throttled by AUTH_COOKIE_REFRESH_INTERVAL_MS (default 1 hour) so web does not rewrite the cookie on every request.
- On renewal, web may periodically revalidate the GitHub identity via API using AUTH_GITHUB_REVALIDATE_INTERVAL_MS (default matches cookie refresh interval).

### Scalar and OpenAPI (API app only)

- UI endpoint: GET /docs (Scalar)
- Spec endpoint: GET /openapi.json (generated by API service)
- Token helper endpoint: GET /docs/auth/token (returns short-lived Bearer token for protected route testing)
- Root redirect when enabled: GET / -> /docs
- Availability guard:
  - API_DOCS_ENABLED=true

## Frontend and UX (Current)

1. Routing

- Public route: /login
- Authenticated shell route: /
- Child routes: home (/), projects (/projects), activity (/activity), admin (/admin)
- Catch-all redirects to /

2. Route guards

- Unauthenticated users are redirected to /login
- Authenticated users are redirected away from /login to home
- /admin requires ADMIN role, non-admin users are redirected home

3. Navigation and shell

- Left sidebar with Home, Projects, Activity
- Admin-only Configuration nav item
- Bottom-left user panel with avatar/initials, username, role, sign out

4. Themes

- Theme options: ocean (default), light, dark
- Theme choice stored in localStorage key thor-theme
- Theme applies through CSS custom properties + Tailwind utility classes

5. Home page proof

- Calls protected endpoint /api/hello on mount
- Displays Hello World status to verify BFF-to-API auth path is functioning

## Runtime Configuration

1. Root scripts

- npm run dev: starts api and web together
- npm run build: builds all workspaces
- npm run typecheck: typechecks all workspaces
- npm run db:migrate: runs Prisma migration for api workspace

2. Web env (apps/web/.env)

- GITHUB_CLIENT_ID
- GITHUB_CLIENT_SECRET
- GITHUB_CALLBACK_URL
- SESSION_SECRET
- INTERNAL_API_SECRET
- API_URL (default http://localhost:5174)
- Optional auth tuning:
  - AUTH_COOKIE_MAX_AGE_MS controls the idle timeout window for signed-in users. If the app is unused for this long, the next request requires login. (default 28800000 / 8 hours.)
  - AUTH_COOKIE_REFRESH_INTERVAL_MS controls how often active use causes web to renew the auth cookie. (default 3600000 / 1 hour.)
  - AUTH_GITHUB_REVALIDATE_INTERVAL_MS controls how often active sessions re-check the GitHub identity during cookie renewal. (default matches AUTH_COOKIE_REFRESH_INTERVAL_MS.)
  - AUTH_USER_CACHE_TTL_MS controls how long one resolved user record is reused on the server before re-fetching that user ID from the internal auth API/DB (to re-check existence and current role). (default 600000 / 10 minutes)
  - GITHUB_OAUTH_SCOPE controls requested GitHub OAuth scopes. (default read:user user:email)
- Optional debug/tuning: AUTH_DEBUG, VITE_AUTH_DEBUG, API_READY_RETRY_MS, API_READY_TIMEOUT_MS

3. API env (apps/api/.env)

- INTERNAL_API_SECRET
- DATABASE_URL
- NODE_ENV
- GITHUB_CLIENT_ID (required by API for refresh-token exchange)
- GITHUB_CLIENT_SECRET (required by API for refresh-token exchange)
- GITHUB_TOKEN_ENCRYPTION_KEY (used by API for token-at-rest encryption/decryption)
- Optional debug: AUTH_DEBUG
- Optional docs toggle: API_DOCS_ENABLED (default off)

## Verification Checklist (Current Code)

1. Run npm run dev from repo root
2. API and web start (default: 5174 and 5173)
3. Open http://localhost:5173
4. Unauthenticated navigation redirects to /login
5. Sign in with GitHub completes OAuth and lands on home
6. Home view shows protected API result from /api/hello
7. curl http://localhost:5174/api/hello without JWT returns 401
8. Sign out clears auth cookies and returns to login
9. Theme button cycles ocean -> light -> dark and persists after reload
10. Admin users see Configuration nav item and /admin page; non-admin users do not
11. With API_DOCS_ENABLED=true, API root http://localhost:5174 redirects to /docs
12. Generated OpenAPI is reachable at http://localhost:5174/openapi.json
13. GET http://localhost:5174/docs/auth/token returns a short-lived token that can be used to call protected routes like /api/hello
14. After sign-in, GET http://localhost:5173/auth/github/user returns live GitHub profile data under the logged-in user security context

## Deferred (Not in MVP)

1. Containerized deployment and Azure hosting
2. IaC rollout (Bicep/Terraform)
3. Network-level API isolation in production
4. Expanded feature pages beyond placeholder content

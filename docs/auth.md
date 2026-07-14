# Authentication Flow

This project uses GitHub OAuth on the web server, then a signed auth cookie for browser auth state.

The steps below map directly to the P1 to P7 logs in the code.

Trace prefixes:

- [auth] = web auth pipeline logs.
- [api-auth] = API internal-auth + GitHub-call logs.
- Tokens are never logged directly; traces only log presence/length.

## Flow Diagram (Plain Text)

```text
P0  Browser -> Web: GET /auth/me
    - 200 user: already signed in
    - 401: continue to login/OAuth

P1  Browser -> Web: GET /auth/github
    Web creates traceId + csrf state cookie (thor.oauth.state)
    Web -> Browser: 302 to GitHub /login/oauth/authorize

P1.5 Browser <-> GitHub
    User signs in and approves consent
    GitHub -> Browser: 302 to callback with code + state

P2  Browser -> Web: GET /auth/github/callback?code=...&state=...
    Web validates callback state against thor.oauth.state cookie

P3  Web validates state
    - mismatch: redirect /login?error=oauth_state
    - match: continue

P4  Web (passport) calls GitHub APIs
    - exchange code for token
    - GET /user
    - GET /user/emails

P5  Web resolves username from profile

P6  Web -> API: POST /internal/auth/users/github-upsert
    API -> Prisma DB: find/update/create user
    - existing user: keep role from DB
    - new user: default USER
    - API encrypts OAuth token material before persistence
    API -> Web: return user

P7  Web signs auth cookie (thor.auth) with { authenticated, userId }
    Web -> Browser: set thor.auth and redirect to /

After login
    Browser -> Web: /api/*
    Web verifies thor.auth, resolves user by id, signs internal JWT(userId, role)
    API verifies JWT and returns response

Optional after login
  Browser -> Web: GET /auth/github/user
  Web resolves signed-in app user and calls API internal endpoint
  API decrypts stored token and calls GitHub /user with Authorization: Bearer <user_access_token>
  If call fails with stale token and refresh token exists:
    API calls GitHub token endpoint with grant_type=refresh_token
    API stores rotated encrypted token values
    API retries GitHub /user once
  Web -> Browser: GitHub profile payload
```

## P0 Already Signed-In Check (Yes/No)

- Before starting OAuth, the web app checks auth state via GET /auth/me.
- If /auth/me returns 200 with a user: already signed in (Yes), do not start OAuth.
- If /auth/me returns 401: not signed in (No), show login and allow /auth/github.
- In routing, an authenticated user who opens /login is redirected to home.

### How "Already Signed In" Is Determined

- The browser sends cookie thor.auth to the web server.
- thor.auth is a signed JWT cookie containing minimal claims:
  - authenticated=true
  - userId
- The server verifies the cookie signature with SESSION_SECRET.
- The server resolves userId through internal auth API + Prisma.
- If user is resolved, /auth/me returns 200 with user.
- If cookie is missing/invalid or user is missing, /auth/me returns 401.

### Auth Cookie and Expiry

- Cookie name: thor.auth (configurable via AUTH_COOKIE_NAME)
- Cookie type: httpOnly, sameSite=lax, secure in production
- Cookie idle timeout: defaults to 8 hours (AUTH_COOKIE_MAX_AGE_MS)
- This is sliding idle expiry, not a hard absolute session cap:
  - if the app is used within the idle window, web renews the cookie
  - if the app is unused for the full idle window, the next request requires login
- Cookie renewal is throttled by AUTH_COOKIE_REFRESH_INTERVAL_MS (default 1 hour) so active users do not get a Set-Cookie header on every request.
- During renewal, web can periodically revalidate the GitHub identity through API using AUTH_GITHUB_REVALIDATE_INTERVAL_MS.
- Restarting the web server does not invalidate auth cookies by itself.

### OAuth State Cookie

- Cookie name: thor.oauth.state
- Purpose: CSRF protection for the OAuth redirect/callback cycle
- Lifetime: short-lived (10 minutes)
- Behavior: set before redirect to GitHub, cleared on callback

### Why There Are Two Secrets

- SESSION_SECRET
  - Used by the web app to sign/verify the browser auth cookie (thor.auth).
  - Security boundary: browser <-> web server cookie integrity.
- INTERNAL_API_SECRET
  - Used to sign/verify internal JWTs between web and API services.
  - Security boundary: web server <-> API server trust.

Why keep them separate:

- Least privilege: each secret is scoped to one purpose.
- Safer rotation: one can be rotated without breaking the other flow.
- Reduced blast radius: if one leaks, the other boundary remains protected.

### Does It Re-Validate User Still Exists?

- Yes. The web server resolves user by id from internal auth API, which reads Prisma DB.
- If user no longer exists (404), request becomes unauthenticated.
- A short cache exists for user lookups (default 10 minutes via AUTH_USER_CACHE_TTL_MS), so deletion can take up to cache TTL to reflect.
- Separately, during sliding-cookie renewal, web periodically asks API to validate the GitHub identity using the stored OAuth token.
- If GitHub indicates the identity/token is no longer valid, web clears the auth cookie and forces reauthentication.

## P1 Start OAuth

- Route: /auth/github
- The web server creates:
  - A trace id for logging.
  - A CSRF state value.
- It stores trace id + state in short-lived cookie thor.oauth.state.
- It redirects the browser to GitHub authorize URL.
- Redirect contains key query params:
  - client_id
  - redirect_uri
  - scope=GITHUB_OAUTH_SCOPE (default read:user user:email)
  - state (CSRF value)

## P2 GitHub Callback Received

- Route: /auth/github/callback
- Browser arrives from GitHub with code and state in query string.
- Server reads expected state from thor.oauth.state cookie and compares.
- Server clears thor.oauth.state cookie after callback handling.

## P3 CSRF State Validation

- The server compares callback state with cookie state.
- If missing or mismatch: reject and redirect to login error.
- If valid: continue.

## P4 Exchange + Profile Fetch

- The server calls passport.authenticate("github") with session=false.
- This is server-to-server HTTPS traffic between web server and GitHub.
- Browser stays on callback URL while server does these calls.
- GitHub OAuth returns an access token (and may return refresh token depending on app/token settings).

## P5 Build App Identity Inputs

- From GitHub profile, the app resolves username:
  - profile.username, else displayName, else github-{id}
- This is the app identity key used for local user sync.

## P6 Upsert User In Database

- The web server calls API endpoint:
  - POST /internal/auth/users/github-upsert
- API writes to Prisma User table.
- Role behavior:
  - Existing user: keep role from database.
  - New user: default role USER.
- If available, API receives raw OAuth token values from callback and persists encrypted token fields:
  - githubAccessTokenEncrypted
  - githubRefreshTokenEncrypted
  - githubTokenScopes
  - githubTokenUpdatedAt

## P7 Issue Auth Cookie + Redirect

- Web server signs thor.auth with authenticated=true and userId.
- Browser is redirected to /.

## After Login: API Calls

- Browser calls web /api routes.
- Web guard verifies thor.auth and resolves req.user from internal API.
- Web proxy signs an internal JWT with req.user.id and req.user.role.
- API validates JWT and authorizes request.
- If enough time has passed since last cookie issue, web renews thor.auth and resets the idle timeout window.
- If no authenticated request happens for the full idle timeout window, the next request is 401 and login is required.

## Quick Route Map (What Each One Does)

- GET /auth/me
  - Returns current signed-in user from thor.auth (200) or unauthenticated (401).
- GET /auth/github
  - Starts GitHub OAuth (creates CSRF state cookie, then redirects to GitHub).
- GET /auth/github/callback
  - GitHub returns here with code/state; app validates state and issues auth cookie.
- GET /auth/github/user
  - Calls GitHub /user under logged-in user's OAuth token and returns profile data.
  - Returns 409 if token data is not yet persisted for that user.
- POST /auth/signout
  - Clears auth cookies and returns 204.

## Access Token and Refresh Token Basics

- Access token
  - Short-term bearer credential GitHub returns after OAuth code exchange.
  - Used to call GitHub APIs on behalf of the authenticated GitHub user.
- Refresh token
  - Optional in GitHub OAuth flows; may be absent depending on GitHub app/token configuration.
  - If present, can be exchanged for a new access token when access token expires.
  - Refresh exchange requires API to have GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.
- In Thor
  - Tokens are captured only during OAuth callback.
  - API encrypts access/refresh tokens before persistence.
  - API decrypts token server-side only when making a GitHub API call for that signed-in user.
  - API attempts one refresh-and-retry cycle when GitHub /user fails with stale access token.

## Trace Cookbook

Use these sample lines to follow one end-to-end run.

1. OAuth start and callback (web)

```text
[auth] [8f12ab34] P1 /auth/github initiating OAuth flow CSRF state=...
[auth] [8f12ab34] P2 /auth/github/callback received callback
[auth] [8f12ab34] P3 CSRF state OK
[auth] [8f12ab34] P4 calling passport.authenticate
```

2. Token handoff and persistence boundary (web -> API)

```text
[auth] [8f12ab34] P6 OAuth token handoff to API access=present(len=...) refresh=present(len=...) scopes=read:user user:email
[api-auth] github-upsert: githubId=... username=... access=present refresh=present scopes=read:user user:email
[api-auth] github-upsert: persisted user id=... role=... tokenUpdated=yes
```

3. Later user-context GitHub call (/auth/github/user)

```text
[auth] /auth/github/user: resolving GitHub /user through internal API for userId=...
[api-auth] github-user: lookup requested for userId=...
[api-auth] github-user: access token decrypted in API for userId=...
[api-auth] github-user: GitHub /user success userId=... login=...
[auth] /auth/github/user: GitHub lookup succeeded for userId=... login=...
```

3a. Sliding-cookie renewal during active use

```text
[auth] /auth/session: revalidating GitHub identity before cookie renewal userId=...
[auth] /auth/session: GitHub identity revalidated userId=... login=...
[auth] /auth/session: sliding auth cookie renewed userId=...
```

4. Common failure signatures

```text
[auth] /auth/github/user: no stored GitHub token for userId=...; sign-in refresh required
[api-auth] github-user: no stored access token userId=...
[api-auth] github-user: GitHub /user failed userId=... status=401
```

If refresh succeeds, traces include:

```text
[api-auth] github-user: GitHub /user failed userId=... status=401; attempting refresh if available
[api-auth] github-user: token refresh succeeded userId=...; retrying GitHub /user
```

If periodic GitHub revalidation determines the identity is no longer valid, traces include:

```text
[auth] /auth/session: GitHub identity no longer valid; clearing auth cookie userId=...
```

## Auth Debug Flags

- AUTH_DEBUG
  - Enables verbose auth logging on server-side auth paths (web and API).
  - Intended for local debugging; disable in production.
- VITE_AUTH_DEBUG
  - Enables verbose browser-side auth logs (store/router initialization and guards).
  - Intended for local debugging; disable in production.

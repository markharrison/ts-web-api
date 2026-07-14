-- Persist encrypted GitHub OAuth token material for server-side GitHub API calls.
ALTER TABLE "User" ADD COLUMN "githubAccessTokenEncrypted" TEXT;
ALTER TABLE "User" ADD COLUMN "githubRefreshTokenEncrypted" TEXT;
ALTER TABLE "User" ADD COLUMN "githubTokenScopes" TEXT;
ALTER TABLE "User" ADD COLUMN "githubTokenUpdatedAt" DATETIME;

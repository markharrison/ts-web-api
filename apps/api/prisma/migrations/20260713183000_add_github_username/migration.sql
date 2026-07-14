-- Add explicit GitHub handle storage for easier identity/debug visibility.
ALTER TABLE "User" ADD COLUMN "githubUsername" TEXT;

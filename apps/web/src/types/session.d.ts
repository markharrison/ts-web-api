type Role = "USER" | "ADMIN";

export interface SessionUser {
  id: string;
  githubId: string;
  username: string;
  avatarUrl: string | null;
  role: Role;
}

declare global {
  namespace Express {
    interface User extends SessionUser {}
  }
}

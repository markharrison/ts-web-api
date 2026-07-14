# Thor

Thor is a local full-stack TypeScript app with:

- Web app (`apps/web`) built with Vue + Vite and a small Express BFF layer.
- API app (`apps/api`) built with Express + Prisma (SQLite).
- GitHub OAuth sign-in with a signed auth cookie and internal API auth routes.

## Documentation

- Runtime/spec details: [docs/spec.md](docs/spec.md)

- Authentication details: [docs/auth.md](docs/auth.md)

## Local Dev Notes

- Start both apps from repo root:

  ```bash
  npm run dev
  ```

- Typecheck all workspaces:

  ```bash
  npm run typecheck
  ```

## Notes

### Prisma

```bash
npm exec --workspace @thor/api prisma studio
```

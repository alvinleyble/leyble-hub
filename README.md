# Leyble Hub

Private, internal admin app for **Leyble General Merchandise** — a wholesale beverage distributor
in Antipolo, Philippines. Manages outgoing orders, incoming supplies, inventory, customers, and
personnel. Not customer-facing. Ships as an Android APK (Capacitor) for the store's tablets,
and as a back-office website on Cloudflare (`hub-staging.leyblestore.com`, sign-in only, no new
orders — [ADR 0027](docs/adr/0027-website-as-a-back-office-client.md)), both backed by a cloud
Express + PostgreSQL API that serves no pages itself.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, Tailwind CSS v3 |
| Backend | Node.js + Express, raw `pg` (no ORM) |
| Auth | JWT — Bearer token (native app) / HTTP-only SameSite=Strict cookie (the website and local browser dev). Single session per account. Sign-up on the sign-in screen, guarded by one store code (`SIGNUP_CODE`, off when unset — [ADR 0024](docs/adr/0024-sign-up-guarded-by-a-store-code.md)); each person changes their own name, email and password in Settings > Profile |
| Database | PostgreSQL 15+ (Row Level Security enabled across all tables) |
| Hosting | Express on Northflank (prod) & Render (staging), Postgres on Supabase |

## Quick start

```bash
# backend (port 3000)
cd server && node src/index.js
# frontend (port 5173)
cd client && npm run dev
```

Full setup (DB, env, migrate, seed): **[docs/operations/local-development.md](docs/operations/local-development.md)**.

## Documentation

All docs live in **[`docs/`](docs/README.md)**. Start with the
**[AI Context Primer](docs/AI_CONTEXT.md)** for a full-system overview.

| | |
|---|---|
| Product requirements | [docs/product/PRD.md](docs/product/PRD.md) |
| Glossary | [docs/product/glossary.md](docs/product/glossary.md) |
| Architecture & 3-Tier Model | [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) |
| Database reference | [docs/architecture/DATABASE.md](docs/architecture/DATABASE.md) |
| API reference | [docs/architecture/API.md](docs/architecture/API.md) |
| Order lifecycle | [docs/architecture/order-lifecycle.md](docs/architecture/order-lifecycle.md) |
| Architectural Decision Records | [docs/adr/](docs/adr/) |
| Local dev | [docs/operations/local-development.md](docs/operations/local-development.md) |
| Development & Staging DB | [docs/operations/development-database.md](docs/operations/development-database.md) |
| Android build / deploy | [docs/operations/android.md](docs/operations/android.md) |

Agent/contributor working rules: **[CLAUDE.md](CLAUDE.md)**.

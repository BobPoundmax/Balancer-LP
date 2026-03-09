# Balancer LP Bot (MVP)

Telegram Mini App + backend for automated management of **Uniswap v3 concentrated liquidity** positions.

## Overview

- **Frontend:** Next.js Telegram Mini App (WalletConnect, strategy creation, position monitoring).
- **Backend:** API (NestJS/Fastify), Price Engine, Strategy Engine, Execution Worker (BullMQ).
- **Networks (MVP):** Arbitrum, Base, Optimism, Polygon.
- **Pools (MVP):** ETH/USDC, WETH/USDC, WBTC/USDC; fee tiers 500, 3000, 10000 bps.
- **Execution:** Biconomy (smart account + session); user signs in-app once, rebalances run automatically.

## Stack

- Monorepo: **npm workspaces** (minimal, no Turborepo/Nx).
- DB: **Prisma** + PostgreSQL.
- Blockchain: **ethers v6**; pool price from Uniswap v3 `slot0()`; separate `pool_prices` table.
- Queue: Redis + BullMQ.
- Mini App deploy: Vercel; client-side render.

## Development

1. Clone and install: `npm install` (from repo root).
2. PostgreSQL and Redis (local or Docker).
3. Copy `.env.example` to `.env`, set `DATABASE_URL`, `REDIS_URL`. Optionally set `ARBITRUM_RPC_URL`, `BASE_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL` (defaults are in `apps/api/prisma/defaults.ts`).
4. Run migrations and seed: `npm run db:migrate`, `npm run db:seed` (seed creates networks and pools: WETH/USDC, WBTC/USDC × fee 500/3000/10000 bps per network).
5. Start services (API, Price Engine, Strategy Engine, Execution Worker, Mini App) per app README.

See `docs/` for the full MVP implementation plan (when added).

## License

Private / TBD.

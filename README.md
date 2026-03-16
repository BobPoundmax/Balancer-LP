# Balancer LP Bot (MVP)

Telegram Mini App + backend for automated management of **Uniswap v3 concentrated liquidity** positions.

## Overview

- **Frontend:** Next.js Telegram Mini App (WalletConnect, strategy creation, position monitoring).
- **Backend:** API (NestJS/Fastify), Price Engine, Strategy Engine, Execution Worker (BullMQ).
- **Networks (MVP):** Arbitrum, Base, Optimism, Polygon.
- **Pools (MVP):** ETH/USDC, WETH/USDC, WBTC/USDC; fee tiers 500, 3000, 10000 bps.
- **Execution:** Biconomy (smart account + session); user signs in-app once, rebalances run automatically.
- **Token approval:** Batched in the execution worker: the first-position mint job sends one userOp that does `approve` (token0), `approve` (token1), then `mint`. The user does not sign separate approve txs in the Mini App; they only create the strategy (with amounts) and delegate.

## Stack

- Monorepo: **npm workspaces** (minimal, no Turborepo/Nx).
- DB: **Prisma** + PostgreSQL.
- Blockchain: **ethers v6**; pool price from Uniswap v3 `slot0()`; separate `pool_prices` table.
- Queue: Redis + BullMQ.
- Mini App deploy: Vercel; client-side render.

## Development

### Prerequisites

1. **Node.js** 18+ and **npm**.
2. **PostgreSQL** and **Redis** — either install locally or use Docker (see below).
3. Copy `.env.example` to `.env` in the repo root и заполните все нужные переменные: `DATABASE_URL`, `REDIS_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WC_PROJECT_ID` (и при необходимости RPC/Biconomy/Telegram vars).

### Start PostgreSQL and Redis (Docker)

If you use Docker Desktop, you can start the database and Redis with:

- **`start-docker.bat`** — Starts PostgreSQL and Redis in containers. Creates the `balancer_lp` database on first run. After it finishes, add to `.env`:
  ```env
  DATABASE_URL="postgresql://postgres:postgres@localhost:5432/balancer_lp"
  REDIS_URL="redis://localhost:6379"
  ```
- **`stop-docker.bat`** — Stops the containers. Data is kept in Docker volumes.

Then run `npm run db:migrate`, `npm run db:seed`, and `start.bat`.

### First-time setup

```bash
npm install
npm run db:migrate
npm run db:seed
```

Seed creates networks (Arbitrum, Base, Optimism, Polygon) and pools (WETH/USDC, WBTC/USDC × fee 500/3000/10000 bps per network).

**After changing the Prisma schema** (e.g. adding a field like `Strategy.active`): run `npm run db:generate`, then `npm run db:migrate` if you added a migration. If you see `Unknown argument 'active'` (or similar), stop all services (API, workers), run `npm run db:generate`, then start again so the new client is loaded.

### Start all services (Windows)

Run from the repo root:

- **`start.bat`** — Opens five terminal windows: API (port 3001), Price Engine, Strategy Engine, Execution Worker, Web (port 3000).
- **`start.bat migrate`** — Same as above but runs `db:migrate` and `db:seed` before starting (use once or when DB changed).

### Stop services (Windows)

- **`stop.bat`** — Stops the API and Web (processes using ports 3000 and 3001). Close the Price Engine, Strategy Engine, and Execution Worker terminal windows manually, or leave them running.

### Start/stop (manual)

From repo root:

- Start: `npm run dev:api`, `npm run dev:price-engine`, `npm run dev:strategy-engine`, `npm run dev:execution-worker`, `npm run dev:web` (each in its own terminal).
- Stop: Ctrl+C in each terminal.

### Tests

- **Unit tests:** From repo root run `npm run test`. Uses Vitest; no database or Redis required (mocks are used for API tests).
- **Integration tests:** Run `npm run test:integration` to verify the API against a real PostgreSQL and Redis. You must:
  1. Start PostgreSQL and Redis (e.g. `start-docker.bat`).
  2. Use a dedicated test database so dev data is not overwritten — set `DATABASE_URL` to a test DB (e.g. `postgresql://postgres:postgres@localhost:5432/balancer_lp_test`). Create the DB if needed (e.g. `createdb balancer_lp_test`), then run migrations and seed for that DB: `DATABASE_URL="...balancer_lp_test" npm run db:migrate` and `DATABASE_URL="...balancer_lp_test" npm run db:seed`.
  3. Set `REDIS_URL` (e.g. `redis://localhost:6379`; can be the same as dev).
  4. Ensure `.env` (or the env used when running the script) contains `DATABASE_URL` and `REDIS_URL` for the test DB and Redis, then run `npm run test:integration`.

Integration tests are in `apps/api/src/*.integration.test.ts` (and optionally in `apps/execution-worker`). They are excluded from `npm run test`.

### URLs

- **API:** http://localhost:3001 — GET `/` returns a welcome JSON; only `/api/*` and `/health` are used by the Mini App (404 on other paths is expected).
- **Web (Mini App):** http://localhost:3000

The Mini App calls the API using `NEXT_PUBLIC_API_URL`. For local dev this should be `http://localhost:3001`. Все переменные окружения (включая `NEXT_PUBLIC_API_URL` и `NEXT_PUBLIC_WC_PROJECT_ID` для WalletConnect) задаются в корневом `.env` (на основе `.env.example`); отдельные `.env`-файлы внутри `apps/web` не используются.

### Execution (Biconomy) and on-chain positions

Without **Biconomy** bundler URL(s) configured in `.env`, the **Execution Worker** runs in stub mode: it does not send real transactions. When you create a strategy and complete the flow, the strategy is saved and a mint job is enqueued, but the worker only logs the action and returns a fake tx hash. No position is opened on Uniswap, and the card in "Open Positions" will show "On-chain position not created yet" with disabled action buttons.

To open and manage real positions:

1. Add per-network bundler URLs in `.env` (e.g. `ARBITRUM_BUNDLER_URL`, `BASE_BUNDLER_URL`, `OPTIMISM_BUNDLER_URL`, `POLYGON_BUNDLER_URL` — see `.env.example`). Use the same path for `BICONOMY_SESSION_STORAGE_PATH` on both API and execution-worker (default `./sessionStorageData`).
2. Configure `AA_GAS_MODE`:
   - `auto` (default): use paymaster only when `BICONOMY_PAYMASTER_URL` is set; otherwise smart account native prefund is required.
   - `sponsored`: require working paymaster for target chain (`ARBITRUM_PAYMASTER_URL` / `BASE_PAYMASTER_URL` / `OPTIMISM_PAYMASTER_URL` / `POLYGON_PAYMASTER_URL`, or fallback `BICONOMY_PAYMASTER_URL`), fail fast if missing.
   - `prefund`: never use paymaster; smart account must hold native token for gas.
   - For production and to avoid `AA21 didn't pay prefund` surprises, prefer `AA_GAS_MODE=sponsored`.
3. **Session signer:** Each user must sign a Biconomy session once (in the Mini App or via a script). The signed session data is stored in the database (`Wallet.biconomySessionData`, `Wallet.biconomySignersData`) and optionally under `BICONOMY_SESSION_STORAGE_PATH`. The execution worker loads session from the DB and syncs it to the session storage path before creating the Biconomy client. If you see **"Session signer is not provided"**, no session has been saved for that wallet. The Mini App should: (1) create a Biconomy session (user signs in their wallet once), (2) send the resulting `sessionData` and `signersData` to `POST /api/strategy/:id/delegate` with body `{ sessionData, signersData }`. The API saves them to the Wallet record and to the session storage path. Until the Mini App implements Biconomy session creation, you can create and store the session by other means (e.g. a script that uses Biconomy SDK and then calls the delegate API with the session payload).

### Background rebalance readiness checklist

Before enabling auto-rebalance in staging/production, verify:

1. **Services are running:** API, price-engine, strategy-engine, execution-worker, PostgreSQL, Redis.
2. **Chain config is complete:** RPC URLs + bundler URL for each active chain.
3. **Gas path is valid:** paymaster URL is configured for each active chain when `AA_GAS_MODE=sponsored`; otherwise smart account has native gas prefund.
4. **Session is present:** `WalletSession` or `Wallet` contains `biconomySessionData` and `biconomySignersData` for the target wallet/chain.
5. **Price feed freshness:** `pool_prices` has current entries for active pools, otherwise rebalance is skipped or fails.
6. **Queue health:** `lp-jobs` is consumed by execution-worker (no stuck pending backlog).

You can run API preflight before delegation/enable-tracking:

- `POST /api/aa/preflight` with `{ chainId, walletAddress?, smartAccountAddress?, requireSmartAccount? }`
- For pre-session config check use `requireSmartAccount: false` (or omit it).
- For strict validation before enabling tracking use `requireSmartAccount: true` with `smartAccountAddress`.
- If preflight fails with prefund requirement, fund the smart account or configure sponsorship to avoid AA21 (`didn't pay prefund`).

### Quick AA21 verification (manual rebalance)

1. Set `.env`: `AA_GAS_MODE=sponsored` and configure paymaster URL for the target chain (`<CHAIN>_PAYMASTER_URL` or `BICONOMY_PAYMASTER_URL` fallback).
2. Run preflight:
   - `POST /api/aa/preflight` with `{ "chainId": <id>, "smartAccountAddress": "0x...", "requireSmartAccount": true }`.
   - Expect `ok: true` and `code: "AA_OK_SPONSORED"`.
3. Trigger manual rebalance for an existing tracked position (`POST /api/strategy/rebalance` or "Rebalance now" in Mini App).
4. Validate outcome:
   - Rebalance job reaches `completed`, no `AA21` / `didn't pay prefund` in worker logs.
   - If paymaster is misconfigured, request must fail early with `AA_PAYMASTER_MISSING` (not runtime AA21).

### Wallets (Trust Wallet, Phantom, etc.)

- In the Mini App, use the **“Browser wallet (MetaMask, Trust Wallet, Phantom, etc.)”** button.
- On **mobile**, open the bot’s Mini App inside your wallet’s built-in browser (for example Trust Wallet or Phantom), then tap **Browser wallet** — the app will connect to the wallet that controls that browser.

## Deployment

To deploy the **Mini App** to production and connect it to Telegram:

1. **Deploy on Vercel** — Use Root Directory `apps/web`, set env var `NEXT_PUBLIC_API_URL` to your API base URL. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
2. **Bot Father** — Set your bot’s **Menu button URL** to the Vercel app URL (HTTPS) so users can open the Mini App from Telegram.

For **testing the Mini App inside Telegram** from your local dev server (HTTPS required), use a tunnel (ngrok or Cloudflare Tunnel) and point the menu button to the tunnel URL. Instructions are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#3-optional-local-tunnel-to-test-in-telegram).

## License

Private / TBD.

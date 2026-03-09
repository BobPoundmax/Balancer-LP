# Price Engine

Node process that runs every **10 minutes**: fetches Uniswap v3 `slot0()` (sqrt price, tick) for each pool in the DB and writes the latest price to the `pool_prices` table.

## Run

From repo root (so `DATABASE_URL` from root `.env` is used):

```bash
npm run dev:price-engine
```

Or from this directory:

```bash
npm run dev
```

Requires:

- **PostgreSQL** with the schema applied (`npm run db:migrate`) and pools seeded (`npm run db:seed`).
- **DATABASE_URL** in `.env` at repo root (or in env).

RPC URLs are read from the `networks` table (seeded from `apps/api/prisma/defaults.ts`). Override per network with `ARBITRUM_RPC_URL`, `BASE_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL`.

## Behaviour

1. Loads all pools with their network (chainId, rpcUrl).
2. Creates one `JsonRpcProvider` per chain.
3. For each pool: calls `getPoolPrice` from `@balancer-lp/blockchain` (Pool.slot0 → price + tick).
4. Upserts into `PoolPrice` by (chainId, poolAddress).

On first start it runs once immediately, then every 10 minutes.

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export async function getNetworks() {
  const r = await fetch(`${API_BASE}/api/networks`);
  if (!r.ok) throw new Error('Failed to fetch networks');
  return r.json();
}

export async function getPools(chainId?: number, feeTier?: number) {
  const params = new URLSearchParams();
  if (chainId != null) params.set('chainId', String(chainId));
  if (feeTier != null) params.set('feeTier', String(feeTier));
  const r = await fetch(`${API_BASE}/api/pools?${params}`);
  if (!r.ok) throw new Error('Failed to fetch pools');
  return r.json();
}

export async function getPoolPrice(chainId: number, poolAddress: string) {
  const r = await fetch(
    `${API_BASE}/api/pool/price?chainId=${chainId}&poolAddress=${encodeURIComponent(poolAddress)}`
  );
  if (!r.ok) throw new Error('Failed to fetch pool price');
  return r.json();
}

export async function getPositions(walletAddress: string) {
  const r = await fetch(
    `${API_BASE}/api/positions?wallet=${encodeURIComponent(walletAddress)}`
  );
  if (!r.ok) throw new Error('Failed to fetch positions');
  return r.json();
}

export async function createStrategy(body: {
  walletAddress: string;
  poolId: string;
  rangePercent: number;
  strategyType: string;
  avgAssetPrice?: number;
  assetAmount?: string;
  stableAmount?: string;
  /** Token amounts in wei for initial mint (enables batched approve+mint in worker). */
  amount0Desired?: string;
  amount1Desired?: string;
}) {
  const r = await fetch(`${API_BASE}/api/strategy/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to create strategy');
  }
  return r.json();
}

export async function delegateStrategy(
  strategyId: string,
  payload?: { signedMessage?: string; delegationPayload?: string }
) {
  const r = await fetch(`${API_BASE}/api/strategy/${encodeURIComponent(strategyId)}/delegate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  if (!r.ok) throw new Error('Failed to record delegation');
  return r.json();
}

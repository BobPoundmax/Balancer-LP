export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
type ApiErrorPayload = {
  error?: string;
  code?: string;
  requiredAction?: string;
  smartAccountAddress?: string;
  chainId?: number;
};

function formatApiError(payload: ApiErrorPayload, fallback: string): string {
  const base = payload.error ?? fallback;
  const hints: string[] = [];
  if (payload.code === 'AA_PREFUND_REQUIRED' && payload.smartAccountAddress) {
    const chainSuffix = payload.chainId != null ? ` on chain ${payload.chainId}` : '';
    hints.push(`Fund smart account ${payload.smartAccountAddress}${chainSuffix}`);
  }
  if (payload.requiredAction) hints.push(payload.requiredAction);
  return hints.length > 0 ? `${base} Required: ${hints.join('. ')}` : base;
}

/** When running inside Telegram Web App, returns initData for API verification (optional). */
function getTelegramInitDataHeader(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const initData = (window as any).Telegram?.WebApp?.initData;
  if (!initData || typeof initData !== 'string') return {};
  return { 'X-Telegram-Init-Data': initData };
}

/** Quick check that the backend is up. Use before loading networks. */
export async function getHealth(): Promise<{ ok: boolean }> {
  const r = await fetch(`${API_BASE}/health`);
  if (!r.ok) throw new Error('Backend unavailable');
  const data = await r.json();
  return data as { ok: boolean };
}

/** GET /api/config — bundler URL per chain for Biconomy session creation. */
export async function getConfig(chainId?: number): Promise<{ bundlerUrlByChainId: Record<string, string> }> {
  const params = chainId != null ? `?chainId=${chainId}` : '';
  const r = await fetch(`${API_BASE}/api/config${params}`);
  if (!r.ok) throw new Error('Failed to fetch config');
  return r.json();
}

export async function preflightAAGas(body: {
  chainId: number;
  walletAddress?: string;
  smartAccountAddress?: string;
  requireSmartAccount?: boolean;
}): Promise<{ ok: boolean; code: string; mode: string; message: string; requiredAction?: string; smartAccountAddress?: string; nativeBalanceWei?: string; chainId?: number }> {
  const r = await fetch(`${API_BASE}/api/aa/preflight`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as ApiErrorPayload;
    throw new Error(formatApiError(e, 'AA preflight failed'));
  }
  return r.json();
}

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

export async function getOpenPositions(walletAddress: string) {
  const r = await fetch(
    `${API_BASE}/api/positions/open?wallet=${encodeURIComponent(walletAddress)}`
  );
  if (!r.ok) throw new Error('Failed to fetch open positions');
  return r.json();
}

/** GET /api/wallet/session — check if wallet has session or auth signature (optional chainId for per-chain) */
export async function getWalletSession(
  walletAddress: string,
  chainId?: number
): Promise<{ hasSession: boolean; hasAuthSignature: boolean }> {
  const params = new URLSearchParams({ wallet: walletAddress });
  if (chainId != null) params.set('chainId', String(chainId));
  const r = await fetch(`${API_BASE}/api/wallet/session?${params}`);
  if (!r.ok) throw new Error('Failed to fetch wallet session');
  return r.json();
}

/** POST /api/wallet/session — save auth signature and/or Biconomy session (optional chainId for per-chain) */
export async function saveWalletSession(payload: {
  walletAddress: string;
  chainId?: number;
  authMessage?: string;
  authSignature?: string;
  sessionData?: unknown;
  signersData?: unknown;
}) {
  const r = await fetch(`${API_BASE}/api/wallet/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error((e as { error?: string }).error ?? 'Failed to save session');
  }
  return r.json();
}

export async function createStrategy(body: {
  walletAddress: string;
  poolId: string;
  rangePercent: number;
  /** Half-width of tick range in steps (e.g. 3 = ±3 ticks). Sent to API when supported. */
  tickRangeHalf?: number;
  strategyType: string;
  avgAssetPrice?: number;
  /** Share of single-sided balance to swap on rebalance / before first mint (0–10000 bps). */
  swapShareBps?: number;
  assetAmount?: string;
  stableAmount?: string;
  /** Token amounts in wei for initial mint (enables batched approve+mint in worker). */
  amount0Desired?: string;
  amount1Desired?: string;
}) {
  const r = await fetch(`${API_BASE}/api/strategy/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to create strategy');
  }
  return r.json();
}

export type DelegatePayload = {
  signedMessage?: string;
  delegationPayload?: string;
  /** Biconomy session data (user signs once in the app). Stored in DB and used by the execution worker. */
  sessionData?: unknown;
  /** Biconomy signers data for the session. */
  signersData?: unknown;
  /** Smart account address from Biconomy; stored on wallet for execution worker. */
  smartAccountAddress?: string;
  /** Token amounts in wei for initial mint; sent when delegating so API can enqueue mint job after session is saved. */
  amount0Desired?: string;
  amount1Desired?: string;
};

/** Register a position after user has minted on-chain (MVP manual flow). */
export async function registerPosition(strategyId: string, body: { tokenId: string; lowerTick: number; upperTick: number }) {
  const r = await fetch(`${API_BASE}/api/strategy/${encodeURIComponent(strategyId)}/position`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error((e as { error?: string }).error ?? 'Failed to register position');
  }
  return r.json();
}

export async function delegateStrategy(strategyId: string, payload?: DelegatePayload) {
  const r = await fetch(`${API_BASE}/api/strategy/${encodeURIComponent(strategyId)}/delegate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(payload ?? {}),
  });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as ApiErrorPayload;
    throw new Error(formatApiError(e, 'Failed to record delegation'));
  }
  return r.json();
}

export async function rebalanceStrategy(body: {
  strategyId: string;
  positionId?: string;
  reason?: string;
}) {
  const r = await fetch(`${API_BASE}/api/strategy/rebalance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to trigger rebalance');
  }
  return r.json();
}

export async function claimFees(body: { strategyId: string; positionId?: string }) {
  const r = await fetch(`${API_BASE}/api/strategy/claim-fees`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to trigger claim fees');
  }
  return r.json();
}

export async function closePosition(body: { strategyId: string; positionId?: string }) {
  const r = await fetch(`${API_BASE}/api/strategy/close-position`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to trigger close position');
  }
  return r.json();
}

/** Stop tracking and rebalancing for this strategy; position stays open on-chain. */
export async function stopTrackingStrategy(strategyId: string) {
  const r = await fetch(`${API_BASE}/api/strategy/stop-tracking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify({ strategyId }),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error ?? 'Failed to stop tracking');
  }
  return r.json();
}

export async function enableTracking(body: {
  walletAddress: string;
  chainId: number;
  tokenId: string;
  strategyType?: string;
  rangePercent?: number;
  tickRangeHalf?: number;
  swapShareBps?: number;
  sessionData?: unknown;
  signersData?: unknown;
  smartAccountAddress?: string;
}) {
  const r = await fetch(`${API_BASE}/api/strategy/enable-tracking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTelegramInitDataHeader() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as ApiErrorPayload;
    throw new Error(formatApiError(e, 'Failed to enable tracking'));
  }
  return r.json();
}

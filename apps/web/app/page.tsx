'use client';

import { useState } from 'react';
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSignMessage } from 'wagmi';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { parseUnits, formatUnits } from 'viem';
import {
  API_BASE,
  getHealth,
  getNetworks,
  getPools,
  getPoolPrice,
  getPositions,
  getWalletSession,
  saveWalletSession,
  createStrategy,
  delegateStrategy,
  type DelegatePayload,
  rebalanceStrategy,
  claimFees,
  closePosition,
  stopTrackingStrategy,
} from '../lib/api';
import { ERC20_BALANCE_ABI } from '../lib/abis';

type Step = 'connect' | 'network' | 'pair' | 'fee' | 'params' | 'confirm' | 'delegate';

/** Pair options for selection (asset/stable). ETH displays for WETH pool. */
const PAIR_OPTIONS: { label: string; asset: string; stable: string }[] = [
  { label: 'ETH/USDC', asset: 'WETH', stable: 'USDC' },
  { label: 'WETH/USDC', asset: 'WETH', stable: 'USDC' },
  { label: 'WBTC/USDC', asset: 'WBTC', stable: 'USDC' },
  { label: 'ETH/USDT', asset: 'WETH', stable: 'USDT' },
  { label: 'WETH/USDT', asset: 'WETH', stable: 'USDT' },
  { label: 'WBTC/USDT', asset: 'WBTC', stable: 'USDT' },
];

const FEE_TIERS = [500, 3000, 10000] as const;

/** Chain IDs where WETH is wrapped native ETH; we show native + WETH as available balance. */
const NATIVE_ETH_CHAIN_IDS = new Set([42161, 8453, 10]); // Arbitrum, Base, Optimism

type StrategyItem = {
  id: string;
  active?: boolean;
  pool?: { token0Symbol: string; token1Symbol: string };
  rangePercent: number;
  strategyType: string;
  latestPosition?: { id: string; tokenId: string };
  metrics?: {
    depositValue: number | null;
    positionValue: number | null;
    fees: number | null;
    strategyPnl: number | null;
    holdBenchmark: number | null;
    pureIl: number | null;
    netVsHold: number | null;
  };
};

function PositionCard({
  strategy,
  onSuccess,
}: {
  strategy: StrategyItem;
  onSuccess: () => void;
}) {
  const rebalanceMutation = useMutation({
    mutationFn: () =>
      rebalanceStrategy({
        strategyId: strategy.id,
        positionId: strategy.latestPosition?.id,
      }),
    onSuccess,
  });
  const claimFeesMutation = useMutation({
    mutationFn: () =>
      claimFees({
        strategyId: strategy.id,
        positionId: strategy.latestPosition?.id,
      }),
    onSuccess,
  });
  const closePositionMutation = useMutation({
    mutationFn: () =>
      closePosition({
        strategyId: strategy.id,
        positionId: strategy.latestPosition?.id,
      }),
    onSuccess,
  });

  const stopTrackingMutation = useMutation({
    mutationFn: () => stopTrackingStrategy(strategy.id),
    onSuccess,
  });

  const hasPosition = !!strategy.latestPosition?.id;
  const isActive = strategy.active !== false;

  return (
    <div className="positionCard">
      <div className="positionCardHeader">
        <p>
          <strong>
            {strategy.pool?.token0Symbol}/{strategy.pool?.token1Symbol}
          </strong>{' '}
          <span className="textMuted">— {strategy.id.slice(0, 8)}…</span>
        </p>
        {isActive ? (
          <button
            type="button"
            className="btn btnIcon btnTrash"
            onClick={() => stopTrackingMutation.mutate()}
            disabled={stopTrackingMutation.isPending}
            title="Отключить отслеживание и ребаланс (позиция остаётся открытой)"
            aria-label="Отключить отслеживание и ребаланс"
          >
            {stopTrackingMutation.isPending ? '…' : '🗑'}
          </button>
        ) : (
          <span className="trackingOffBadge" title="Отслеживание отключено">Отключено</span>
        )}
      </div>
      <p className="textMuted">
        Range: {strategy.rangePercent}% | Type: {strategy.strategyType}
      </p>
      {!hasPosition && (
        <p className="textMuted" style={{ marginTop: 8 }}>
          On-chain position not created yet. Complete the delegation step and ensure Biconomy bundler URL for this network is set in .env so the execution worker can submit the mint transaction.
        </p>
      )}
      {strategy.latestPosition && (
        <p className="textMuted">Position tokenId: {strategy.latestPosition.tokenId}</p>
      )}
      {strategy.metrics && (
        <div className="metrics">
          <p>Deposit value: {strategy.metrics.depositValue != null ? strategy.metrics.depositValue : '—'}</p>
          <p>Position value: {strategy.metrics.positionValue != null ? strategy.metrics.positionValue : '—'}</p>
          <p>Fees: {strategy.metrics.fees != null ? strategy.metrics.fees : '—'}</p>
          <p>Strategy PnL: {strategy.metrics.strategyPnl != null ? strategy.metrics.strategyPnl : '—'}</p>
          <p>Hold benchmark: {strategy.metrics.holdBenchmark != null ? strategy.metrics.holdBenchmark : '—'}</p>
          <p>Pure IL: {strategy.metrics.pureIl != null ? strategy.metrics.pureIl : '—'}</p>
          <p>Net vs hold: {strategy.metrics.netVsHold != null ? strategy.metrics.netVsHold : '—'}</p>
        </div>
      )}
      <div className="positionCardActions">
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => rebalanceMutation.mutate()}
          disabled={!hasPosition || rebalanceMutation.isPending}
        >
          {rebalanceMutation.isPending ? 'Rebalancing…' : 'Manual Rebalance'}
        </button>
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => claimFeesMutation.mutate()}
          disabled={!hasPosition || claimFeesMutation.isPending}
        >
          {claimFeesMutation.isPending ? 'Claiming…' : 'Claim Fees'}
        </button>
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => closePositionMutation.mutate()}
          disabled={!hasPosition || closePositionMutation.isPending}
        >
          {closePositionMutation.isPending ? 'Closing…' : 'Close Position'}
        </button>
      </div>
      {(rebalanceMutation.isError || claimFeesMutation.isError || closePositionMutation.isError || stopTrackingMutation.isError) && (
        <p className="textError">
          {(rebalanceMutation.error ?? claimFeesMutation.error ?? closePositionMutation.error ?? stopTrackingMutation.error) instanceof Error
            ? (rebalanceMutation.error ?? claimFeesMutation.error ?? closePositionMutation.error ?? stopTrackingMutation.error)!.message
            : 'Action failed'}
        </p>
      )}
    </div>
  );
}

export default function Home() {
  const [step, setStep] = useState<Step>('connect');
  const [selectedChainId, setSelectedChainId] = useState<number | null>(null);
  const [selectedPairLabel, setSelectedPairLabel] = useState<string>('');
  const [selectedPair, setSelectedPair] = useState<{ asset: string; stable: string } | null>(null);
  const [selectedPoolId, setSelectedPoolId] = useState<string | null>(null);
  const [selectedPool, setSelectedPool] = useState<any>(null);
  const [rangePercent, setRangePercent] = useState<string>('1');
  const [strategyType, setStrategyType] = useState<'simple' | 'swap_middle' | 'avoid_il'>('simple');
  const [avgAssetPrice, setAvgAssetPrice] = useState<string>('');
  const [assetAmount, setAssetAmount] = useState<string>('');
  const [stableAmount, setStableAmount] = useState<string>('');
  const [createdStrategyId, setCreatedStrategyId] = useState<string | null>(null);

  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: isConnectPending } = useConnect();
  const { disconnect } = useDisconnect();
  const queryClient = useQueryClient();

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: getHealth,
    staleTime: 10_000,
    retry: 1,
    enabled: step === 'network',
  });
  const apiUp = healthQuery.isSuccess && healthQuery.data?.ok === true;

  const {
    data: networks = [],
    isLoading: networksLoading,
    isFetching: networksFetching,
    error: networksError,
    refetch: refetchNetworks,
  } = useQuery({
    queryKey: ['networks'],
    queryFn: getNetworks,
    enabled: apiUp,
  });
  const { data: pools = [], isLoading: poolsLoading } = useQuery({
    queryKey: ['pools', selectedChainId],
    queryFn: () => getPools(selectedChainId ?? undefined),
    enabled: !!selectedChainId && (step === 'pair' || step === 'fee'),
  });
  const { data: poolPrice } = useQuery({
    queryKey: ['poolPrice', selectedPool?.network?.chainId, selectedPool?.poolAddress],
    queryFn: () =>
      getPoolPrice(
        selectedPool.network.chainId,
        selectedPool.poolAddress
      ),
    enabled: !!selectedPool?.poolAddress && (step === 'confirm' || step === 'params'),
  });
  const { data: positions = [] } = useQuery({
    queryKey: ['positions', address],
    queryFn: () => getPositions(address!),
    enabled: !!address && step === 'connect',
  });
  const { data: walletSession, refetch: refetchWalletSession } = useQuery({
    queryKey: ['walletSession', address],
    queryFn: () => getWalletSession(address!),
    enabled: !!address && step === 'connect',
  });
  const chainSessionSteps = ['pair', 'fee', 'params', 'confirm'] as const;
  const needChainSessionCheck = chainSessionSteps.includes(step) && !!selectedChainId && !!address;
  const isChainSessionStep =
    step === 'pair' || step === 'fee' || step === 'params' || step === 'confirm';
  const needChainSessionCheck = isChainSessionStep && !!selectedChainId && !!address;
  const {
    data: walletSessionChain,
    refetch: refetchWalletSessionChain,
    isLoading: walletSessionChainLoading,
  } = useQuery({
    queryKey: ['walletSession', address, selectedChainId],
    queryFn: () => getWalletSession(address!, selectedChainId!),
    enabled: needChainSessionCheck,
  });
  const [signSkipped, setSignSkipped] = useState(false);
  const [signSkippedChains, setSignSkippedChains] = useState<number[]>([]);
  const { signMessageAsync, isPending: isSignPending } = useSignMessage();
  const saveSessionMutation = useMutation({
    mutationFn: saveWalletSession,
    onSuccess: (_data, variables) => {
      refetchWalletSession();
      if (variables.chainId != null) refetchWalletSessionChain();
    },
  });
  const hasAuthSignature = !!walletSession?.hasAuthSignature;
  const showSignSessionCard = isConnected && step === 'connect' && !signSkipped && !hasAuthSignature;
  const hasChainSession =
    !!walletSessionChain?.hasSession || !!walletSessionChain?.hasAuthSignature;
  const showChainSignCard =
    needChainSessionCheck &&
    walletSessionChain != null &&
    !hasChainSession &&
    !signSkippedChains.includes(selectedChainId!);

  const paramsBalanceEnabled =
    (step === 'params' || step === 'confirm') &&
    !!address &&
    !!selectedPool?.token0Address &&
    !!selectedPool?.token1Address &&
    !!selectedPool?.network?.chainId;

  const {
    data: token0BalanceWei,
    isPending: token0BalanceLoading,
    isError: token0BalanceError,
  } = useReadContract({
    address: selectedPool?.token0Address as `0x${string}` | undefined,
    abi: ERC20_BALANCE_ABI,
    functionName: 'balanceOf',
    args: address ? [address as `0x${string}`] : undefined,
    chainId: selectedPool?.network?.chainId,
    query: { enabled: paramsBalanceEnabled },
  });

  const {
    data: token1BalanceWei,
    isPending: token1BalanceLoading,
    isError: token1BalanceError,
  } = useReadContract({
    address: selectedPool?.token1Address as `0x${string}` | undefined,
    abi: ERC20_BALANCE_ABI,
    functionName: 'balanceOf',
    args: address ? [address as `0x${string}`] : undefined,
    chainId: selectedPool?.network?.chainId,
    query: { enabled: paramsBalanceEnabled },
  });

  const isWethPoolOnNativeEthChain =
    paramsBalanceEnabled &&
    selectedPool?.token0Symbol === 'WETH' &&
    selectedPool?.network?.chainId != null &&
    NATIVE_ETH_CHAIN_IDS.has(selectedPool.network.chainId);

  const { data: nativeBalance } = useBalance({
    address: address ?? undefined,
    chainId: selectedPool?.network?.chainId,
    query: { enabled: isWethPoolOnNativeEthChain },
  });

  const nativeBalanceWei = nativeBalance?.value ?? BigInt(0);
  const token0BalanceWeiResolved = token0BalanceWei ?? BigInt(0);
  const effectiveAssetBalanceWei = isWethPoolOnNativeEthChain
    ? nativeBalanceWei + token0BalanceWeiResolved
    : token0BalanceWeiResolved;

  const createMutation = useMutation({
    mutationFn: createStrategy,
    onSuccess: (_data: { strategy: { id: string }; jobId: string }) => {
      setCreatedStrategyId(_data.strategy.id);
      setStep('delegate');
    },
  });

  const delegateMutation = useMutation({
    mutationFn: (payload?: DelegatePayload) => delegateStrategy(createdStrategyId!, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['positions', address] });
      setStep('connect');
    },
  });

  if (step === 'connect') {
    return (
      <main className="app">
        <h1>Balancer LP</h1>
        <p className="textMuted">Concentrated liquidity — Mini App</p>
        {!isConnected ? (
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted" style={{ marginBottom: 16 }}>Connect wallet to get started.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {connectors.map((c) => (
                <button
                  key={c.uid}
                  type="button"
                  onClick={() => connect({ connector: c })}
                  disabled={isConnectPending}
                  className="btn btnSecondary btnBlock"
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        ) : showSignSessionCard ? (
          <div className="card" style={{ marginTop: 24 }}>
            <h2 style={{ marginTop: 0 }}>Sign session</h2>
            <p className="textMuted" style={{ marginBottom: 16 }}>
              Sign once to authorize the bot to execute rebalancing for your wallet. The signature is stored securely and used only for this app.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                className="btn btnPrimary"
                disabled={isSignPending || saveSessionMutation.isPending}
                onClick={async () => {
                  if (!address) return;
                  const message = `I authorize Balancer LP Bot to manage my positions.\nTimestamp: ${Date.now()}`;
                  try {
                    const signature = await signMessageAsync({ message });
                    await saveSessionMutation.mutateAsync({
                      walletAddress: address,
                      authMessage: message,
                      authSignature: signature,
                    });
                  } catch (err) {
                    console.error(err);
                    saveSessionMutation.reset();
                  }
                }}
              >
                {isSignPending || saveSessionMutation.isPending ? 'Signing…' : 'Sign session'}
              </button>
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => setSignSkipped(true)}
              >
                Skip for now
              </button>
            </div>
            {saveSessionMutation.isError && (
              <p className="textError" style={{ marginTop: 12 }}>
                {(saveSessionMutation.error as Error).message}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="homeCenter">
              <button
                type="button"
                onClick={() => setStep('network')}
                className="btn btnPrimary btnCreatePosition"
              >
                Create Position
              </button>
            </div>
            <section className="openPositionsSection">
              <h2>Open Positions</h2>
              {positions.length === 0 ? (
                <div className="card">
                  <p className="textMuted">No positions yet. Create one to get started.</p>
                </div>
              ) : (
                <ul className="cardList">
                  {positions.map((s: StrategyItem) => (
                    <li key={s.id}>
                      <PositionCard
                        strategy={s}
                        onSuccess={() => queryClient.invalidateQueries({ queryKey: ['positions', address] })}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    );
  }

  if (step === 'network') {
    const showRetry = healthQuery.isError || (apiUp && networksError);
    const isRetrying = healthQuery.isFetching || (apiUp && networksFetching);

    const handleRetry = () => {
      healthQuery.refetch();
      if (apiUp) refetchNetworks();
    };

    return (
      <main className="app">
        <h2>Select network</h2>

        {healthQuery.isLoading && (
          <p className="textMuted">Checking backend…</p>
        )}

        {apiUp && networksLoading && (
          <p className="textMuted">Loading networks…</p>
        )}

        {healthQuery.isError && (
          <div className="errorBox">
            <p>Backend unavailable. Check that the API is running and reachable.</p>
            <p className="textMuted" style={{ wordBreak: 'break-all' }}>API URL: {API_BASE}</p>
          </div>
        )}

        {apiUp && !networksLoading && networksError && (
          <div className="errorBox">
            <p>Failed to load networks. The request may have failed or timed out.</p>
            <p className="textMuted" style={{ wordBreak: 'break-all' }}>API URL: {API_BASE}</p>
            {networksError instanceof Error && (
              <p className="textMuted">{networksError.message}</p>
            )}
          </div>
        )}

        {apiUp && !networksLoading && !networksError && networks.length === 0 && (
          <p className="textMuted">No networks configured yet.</p>
        )}

        {apiUp && !networksLoading && !networksError && networks.length > 0 && (
          <ul className="cardList">
            {networks.map((n: any) => (
              <li key={n.id}>
                <button
                  type="button"
                  className="listItemBtn"
                  onClick={() => {
                    setSelectedChainId(n.chainId);
                    setStep('pair');
                  }}
                >
                  {n.name} <span className="textMuted">(chainId: {n.chainId})</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="actionsRow">
          {showRetry && (
            <button type="button" onClick={handleRetry} disabled={isRetrying} className="btn btnSecondary">
              {isRetrying ? 'Retrying…' : 'Retry'}
            </button>
          )}
          <button type="button" onClick={() => setStep('connect')} className="btn btnGhost">
            Back
          </button>
        </div>
      </main>
    );
  }

  if (step === 'pair') {
    const selectedNetworkName =
      (networks as any[])?.find((n: any) => n.chainId === selectedChainId)?.name ?? `Chain ${selectedChainId}`;
    if (needChainSessionCheck && walletSessionChainLoading) {
      return (
        <main className="app">
          <h2>Select pair</h2>
          <p className="textMuted">Checking session for {selectedNetworkName}…</p>
          <div className="actionsRow" style={{ marginTop: 16 }}>
            <button type="button" onClick={() => setStep('network')} className="btn btnGhost">
              Back
            </button>
          </div>
        </main>
      );
    }
    if (showChainSignCard) {
      return (
        <main className="app">
          <h2>Sign session for {selectedNetworkName}</h2>
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted" style={{ marginBottom: 16 }}>
              Sign once to authorize the bot to execute rebalancing on this network. The signature is stored for this chain only.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                className="btn btnPrimary"
                disabled={isSignPending || saveSessionMutation.isPending}
                onClick={async () => {
                  if (!address || selectedChainId == null) return;
                  const message = `I authorize Balancer LP Bot for chain ${selectedChainId}.\nTimestamp: ${Date.now()}`;
                  try {
                    const signature = await signMessageAsync({ message });
                    await saveSessionMutation.mutateAsync({
                      walletAddress: address,
                      chainId: selectedChainId,
                      authMessage: message,
                      authSignature: signature,
                    });
                  } catch (err) {
                    console.error(err);
                    saveSessionMutation.reset();
                  }
                }}
              >
                {isSignPending || saveSessionMutation.isPending ? 'Signing…' : 'Sign session'}
              </button>
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => setSignSkippedChains((prev) => [...prev, selectedChainId!])}
              >
                Skip for now
              </button>
            </div>
            {saveSessionMutation.isError && (
              <p className="textError" style={{ marginTop: 12 }}>
                {(saveSessionMutation.error as Error).message}
              </p>
            )}
          </div>
          <div className="actionsRow" style={{ marginTop: 16 }}>
            <button type="button" onClick={() => setStep('network')} className="btn btnGhost">
              Back
            </button>
          </div>
        </main>
      );
    }
    const networkPools = selectedChainId
      ? (pools as any[]).filter((p) => p.network?.chainId === selectedChainId)
      : [];
    if (poolsLoading) {
      return (
        <main className="app">
          <h2>Select pair</h2>
          <p className="textMuted">Loading pairs…</p>
          <div className="actionsRow">
            <button type="button" onClick={() => setStep('network')} className="btn btnGhost">Back</button>
          </div>
        </main>
      );
    }
    const existingPairKeys = new Set(
      networkPools.map((p: any) => {
        const a = p.token0Symbol;
        const b = p.token1Symbol;
        return a < b ? `${a}-${b}` : `${b}-${a}`;
      })
    );
    const availablePairs = PAIR_OPTIONS.filter((opt) =>
      existingPairKeys.has(opt.asset < opt.stable ? `${opt.asset}-${opt.stable}` : `${opt.stable}-${opt.asset}`)
    );
    return (
      <main className="app">
        <h2>Select pair</h2>
        <ul className="cardList">
          {availablePairs.map((opt) => (
            <li key={opt.label}>
              <button
                type="button"
                className="listItemBtn"
                onClick={() => {
                  setSelectedPair(opt);
                  setSelectedPairLabel(opt.label);
                  setStep('fee');
                }}
              >
                {opt.label}
              </button>
            </li>
          ))}
        </ul>
        {availablePairs.length === 0 && !!(pools as any[]).length && (
          <p className="textMuted">No pairs for this network. Run seed to add USDC/USDT pools.</p>
        )}
        <div className="actionsRow">
          <button
            type="button"
            onClick={() => {
              setSelectedPair(null);
              setSelectedPairLabel('');
              setStep('network');
            }}
            className="btn btnGhost"
          >
            Back
          </button>
        </div>
      </main>
    );
  }

  if (step === 'fee') {
    const networkPools = selectedChainId
      ? (pools as any[]).filter((p) => p.network?.chainId === selectedChainId)
      : [];
    const { asset, stable } = selectedPair || { asset: '', stable: '' };
    const pairPools = networkPools.filter(
      (p: any) =>
        (p.token0Symbol === asset && p.token1Symbol === stable) ||
        (p.token0Symbol === stable && p.token1Symbol === asset)
    );
    return (
      <main className="app">
        <p className="pairHeader">{selectedPairLabel}</p>
        <h2>Select fee</h2>
        <ul className="cardList">
          {FEE_TIERS.map((feeBps) => {
            const pool = pairPools.find((p: any) => p.feeBps === feeBps);
            return (
              <li key={feeBps}>
                <button
                  type="button"
                  className="listItemBtn"
                  onClick={() => {
                    if (pool) {
                      setSelectedPoolId(pool.id);
                      setSelectedPool(pool);
                      setStep('params');
                    }
                  }}
                  disabled={!pool}
                >
                  {feeBps} bps {pool ? '' : <span className="textMuted">(not available)</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="actionsRow">
          <button
            type="button"
            onClick={() => {
              setSelectedPoolId(null);
              setSelectedPool(null);
              setStep('pair');
            }}
            className="btn btnGhost"
          >
            Back
          </button>
        </div>
      </main>
    );
  }

  if (step === 'params') {
    return (
      <main className="app">
        {selectedPairLabel && <p className="pairHeader">{selectedPairLabel}</p>}
        <h2>Strategy parameters</h2>
        <div className="card">
          <div className="inputGroup">
            <label>Range %</label>
            <input
              type="number"
              value={rangePercent}
              onChange={(e) => setRangePercent(e.target.value)}
              step="0.1"
              min="0.1"
            />
          </div>
          <div className="inputGroup">
            <label>Strategy</label>
            <select
              value={strategyType}
              onChange={(e) => setStrategyType(e.target.value as 'simple' | 'swap_middle' | 'avoid_il')}
            >
              <option value="simple">Simple rebalance</option>
              <option value="swap_middle">Swap middle range</option>
              <option value="avoid_il">Avoid IL</option>
            </select>
          </div>
          {strategyType === 'avoid_il' && (
            <div className="inputGroup">
              <label>Avg asset price (optional)</label>
              <input
                type="number"
                value={avgAssetPrice}
                onChange={(e) => setAvgAssetPrice(e.target.value)}
                placeholder="optional"
              />
            </div>
          )}
          <div className="inputGroup">
            <label>{(selectedPairLabel === 'ETH/USDC' || selectedPairLabel === 'ETH/USDT') ? 'ETH' : (selectedPool?.token0Symbol ?? 'Asset')} amount</label>
            <p className="textMuted" style={{ marginBottom: 6 }}>
              Balance: {token0BalanceError ? '—' : token0BalanceLoading ? '…' : formatUnits(effectiveAssetBalanceWei, 18)}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="string"
                inputMode="decimal"
                value={assetAmount}
                onChange={(e) => {
                  const raw = e.target.value;
                  try {
                    const enteredWei = parseUnits(raw === '' ? '0' : raw, 18);
                    if (enteredWei > effectiveAssetBalanceWei) {
                      setAssetAmount(formatUnits(effectiveAssetBalanceWei, 18));
                      return;
                    }
                  } catch {
                    /* invalid number, allow typing */
                  }
                  setAssetAmount(raw);
                }}
                placeholder="0"
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => {
                  setAssetAmount(formatUnits(effectiveAssetBalanceWei, 18));
                }}
                disabled={token0BalanceError || (token0BalanceWei === undefined && !isWethPoolOnNativeEthChain) || effectiveAssetBalanceWei === BigInt(0)}
              >
                Max
              </button>
            </div>
            {(() => {
              try {
                if (assetAmount !== '' && parseUnits(assetAmount || '0', 18) > effectiveAssetBalanceWei) {
                  return <p className="textError" style={{ marginTop: 6 }}>Amount exceeds balance</p>;
                }
              } catch {}
              return null;
            })()}
          </div>
          <div className="inputGroup">
            <label>{selectedPool?.token1Symbol ?? 'Stable'} amount</label>
            <p className="textMuted" style={{ marginBottom: 6 }}>
              Balance: {token1BalanceError ? '—' : token1BalanceLoading ? '…' : formatUnits(token1BalanceWei ?? BigInt(0), 6)}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="string"
                inputMode="decimal"
                value={stableAmount}
                onChange={(e) => {
                  const raw = e.target.value;
                  try {
                    const enteredWei = parseUnits(raw === '' ? '0' : raw, 6);
                    if (token1BalanceWei != null && enteredWei > token1BalanceWei) {
                      setStableAmount(formatUnits(token1BalanceWei, 6));
                      return;
                    }
                  } catch {
                    /* invalid number, allow typing */
                  }
                  setStableAmount(raw);
                }}
                placeholder="0"
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => {
                  if (token1BalanceWei !== undefined) setStableAmount(formatUnits(token1BalanceWei, 6));
                }}
                disabled={token1BalanceError || token1BalanceWei === undefined || token1BalanceWei === BigInt(0)}
              >
                Max
              </button>
            </div>
            {(() => {
              try {
                if (token1BalanceWei != null && stableAmount !== '' && parseUnits(stableAmount || '0', 6) > token1BalanceWei) {
                  return <p className="textError" style={{ marginTop: 6 }}>Amount exceeds balance</p>;
                }
              } catch {}
              return null;
            })()}
          </div>
        </div>
        <div className="actionsRow">
          <button
            type="button"
            onClick={() => setStep('confirm')}
            className="btn btnPrimary"
            disabled={(() => {
              try {
                if (assetAmount !== '' && parseUnits(assetAmount || '0', 18) > effectiveAssetBalanceWei) return true;
                if (token1BalanceWei != null && stableAmount !== '' && parseUnits(stableAmount || '0', 6) > token1BalanceWei) return true;
              } catch {}
              return false;
            })()}
          >
            Next
          </button>
          <button type="button" onClick={() => setStep('fee')} className="btn btnGhost">Back</button>
        </div>
      </main>
    );
  }

  if (step === 'confirm') {
    const price = poolPrice?.price ?? null;
    return (
      <main className="app">
        <h2>Confirm strategy</h2>
        <div className="card">
          <p><strong>Pool:</strong> {(selectedPairLabel === 'ETH/USDC' || selectedPairLabel === 'ETH/USDT') ? 'ETH' : selectedPool?.token0Symbol}/{selectedPool?.token1Symbol} <span className="textMuted">({selectedPool?.feeBps} bps)</span></p>
          <p><strong>Range:</strong> {rangePercent}%</p>
          <p><strong>Current price:</strong> {price != null ? price : '—'}</p>
          <p><strong>Deposit:</strong> asset {assetAmount || '0'}, stable {stableAmount || '0'}</p>
        </div>
        <div className="actionsRow">
          <button
            type="button"
            className="btn btnPrimary"
            onClick={() => {
              if (!address || !selectedPoolId) return;
              const amount0Wei = parseUnits(assetAmount || '0', 18);
              const amount1Wei = parseUnits(stableAmount || '0', 6);
              createMutation.mutate({
                walletAddress: address,
                poolId: selectedPoolId,
                rangePercent: parseFloat(rangePercent) || 1,
                strategyType,
                avgAssetPrice: avgAssetPrice ? parseFloat(avgAssetPrice) : undefined,
                assetAmount: assetAmount || undefined,
                stableAmount: stableAmount || undefined,
                amount0Desired: amount0Wei.toString(),
                amount1Desired: amount1Wei.toString(),
              });
            }}
            disabled={
              createMutation.isPending ||
              !address ||
              (() => {
                try {
                  if (assetAmount !== '' && parseUnits(assetAmount || '0', 18) > effectiveAssetBalanceWei) return true;
                  if (token1BalanceWei != null && stableAmount !== '' && parseUnits(stableAmount || '0', 6) > token1BalanceWei) return true;
                } catch {}
                return false;
              })()
            }
          >
            {createMutation.isPending ? 'Creating…' : 'Create strategy'}
          </button>
          <button type="button" onClick={() => setStep('params')} className="btn btnGhost">Back</button>
        </div>
        {createMutation.isError && (
          <p className="textError">{(createMutation.error as Error).message}</p>
        )}
      </main>
    );
  }

  if (step === 'delegate') {
    return (
      <main className="app">
        <h2>Approve automated rebalancing</h2>
        <div className="card">
          <p className="textMuted">
            Allow the bot to rebalance this strategy when price leaves the range. You sign a session once in your wallet; the signed data is stored securely (in the database) and used only for automated rebalancing.
          </p>
        </div>
        <div className="actionsRow">
          <button
            type="button"
            className="btn btnPrimary"
            onClick={() => delegateMutation.mutate()}
            disabled={delegateMutation.isPending || !createdStrategyId}
          >
            {delegateMutation.isPending ? 'Saving…' : 'Approve automated rebalancing'}
          </button>
          <button
            type="button"
            className="btn btnSecondary"
            onClick={() => { queryClient.invalidateQueries({ queryKey: ['positions', address] }); setStep('connect'); }}
          >
            Skip (view positions)
          </button>
        </div>
        {delegateMutation.isError && (
          <p className="textError">{(delegateMutation.error as Error).message}</p>
        )}
      </main>
    );
  }

  return null;
}

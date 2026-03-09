'use client';

import { useState } from 'react';
import { useAccount, useConnect, useDisconnect } from 'wagmi';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { parseUnits } from 'viem';
import {
  API_BASE,
  getHealth,
  getNetworks,
  getPools,
  getPoolPrice,
  getPositions,
  createStrategy,
  delegateStrategy,
} from '../lib/api';

type Step = 'connect' | 'network' | 'pool' | 'params' | 'confirm' | 'delegate' | 'position';

export default function Home() {
  const [step, setStep] = useState<Step>('connect');
  const [selectedChainId, setSelectedChainId] = useState<number | null>(null);
  const [selectedPoolId, setSelectedPoolId] = useState<string | null>(null);
  const [selectedPool, setSelectedPool] = useState<any>(null);
  const [rangePercent, setRangePercent] = useState<string>('1');
  const [strategyType, setStrategyType] = useState<'simple' | 'avoid_il'>('simple');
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
  const { data: pools = [] } = useQuery({
    queryKey: ['pools', selectedChainId],
    queryFn: () => getPools(selectedChainId ?? undefined),
    enabled: step !== 'connect' && step !== 'network',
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
    enabled: !!address && step === 'position',
  });

  const createMutation = useMutation({
    mutationFn: createStrategy,
    onSuccess: (_data: { strategy: { id: string }; jobId: string }) => {
      setCreatedStrategyId(_data.strategy.id);
      setStep('delegate');
    },
  });

  const delegateMutation = useMutation({
    mutationFn: () => delegateStrategy(createdStrategyId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['positions', address] });
      setStep('position');
    },
  });

  if (step === 'connect') {
    return (
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h1>Balancer LP — Mini App</h1>
        {!isConnected ? (
          <>
            <p>Connect wallet to get started.</p>
            {(() => {
              const injectedConnector = connectors.find((c) => c.id === 'injected');
              if (!injectedConnector) return null;
              const wallets = [
                { label: 'MetaMask', id: 'metamask' },
                { label: 'Trust Wallet', id: 'trust' },
                { label: 'Phantom', id: 'phantom' },
              ];
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 280 }}>
                  {wallets.map((w) => (
                    <button
                      key={w.id}
                      onClick={() => connect({ connector: injectedConnector })}
                      disabled={isConnectPending}
                      style={{ padding: '12px 16px', textAlign: 'left' }}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              );
            })()}
          </>
        ) : (
          <>
            <p>Connected: {address?.slice(0, 6)}...{address?.slice(-4)}</p>
            <button onClick={() => setStep('network')} style={{ padding: '8px 16px', marginRight: 8 }}>
              Continue
            </button>
            <button onClick={() => disconnect()} style={{ padding: '8px 16px' }}>
              Disconnect
            </button>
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
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h2>Select network</h2>

        {/* Loading: backend check */}
        {healthQuery.isLoading && (
          <p style={{ marginTop: 8 }}>Checking backend…</p>
        )}

        {/* Loading: networks (only when API is up) */}
        {apiUp && networksLoading && (
          <p style={{ marginTop: 8 }}>Loading networks…</p>
        )}

        {/* Error: backend unavailable */}
        {healthQuery.isError && (
          <div style={{ marginTop: 12 }}>
            <p style={{ color: 'red' }}>
              Backend unavailable. Check that the API is running and reachable.
            </p>
            <p style={{ fontSize: 14, color: '#555', marginTop: 8, wordBreak: 'break-all' }}>
              API URL: {API_BASE}
            </p>
          </div>
        )}

        {/* Error: networks fetch failed */}
        {apiUp && !networksLoading && networksError && (
          <div style={{ marginTop: 12 }}>
            <p style={{ color: 'red' }}>
              Failed to load networks. The request to the API may have failed or timed out.
            </p>
            <p style={{ fontSize: 14, color: '#555', marginTop: 8, wordBreak: 'break-all' }}>
              API URL: {API_BASE}
            </p>
            {networksError instanceof Error && (
              <p style={{ fontSize: 13, color: '#666', marginTop: 4 }}>{networksError.message}</p>
            )}
          </div>
        )}

        {/* Empty: no networks */}
        {apiUp && !networksLoading && !networksError && networks.length === 0 && (
          <p style={{ marginTop: 8 }}>No networks configured yet.</p>
        )}

        {/* Success: list networks */}
        {apiUp && !networksLoading && !networksError && networks.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {networks.map((n: any) => (
              <li key={n.id} style={{ marginBottom: 8 }}>
                <button
                  onClick={() => {
                    setSelectedChainId(n.chainId);
                    setStep('pool');
                  }}
                  style={{ padding: '12px 24px', width: '100%', textAlign: 'left' }}
                >
                  {n.name} (chainId: {n.chainId})
                </button>
              </li>
            ))}
          </ul>
        )}

        {showRetry && (
          <button
            onClick={handleRetry}
            disabled={isRetrying}
            style={{ marginTop: 16, marginRight: 8, padding: '8px 16px' }}
          >
            {isRetrying ? 'Retrying…' : 'Retry'}
          </button>
        )}
        <button onClick={() => setStep('connect')} style={{ marginTop: 16 }}>
          Back
        </button>
      </main>
    );
  }

  if (step === 'pool') {
    const filtered = selectedChainId
      ? pools.filter((p: any) => p.network?.chainId === selectedChainId)
      : pools;
    return (
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h2>Select pool</h2>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {filtered.map((p: any) => (
            <li key={p.id} style={{ marginBottom: 8 }}>
              <button
                onClick={() => {
                  setSelectedPoolId(p.id);
                  setSelectedPool(p);
                  setStep('params');
                }}
                style={{ padding: '12px 24px', width: '100%', textAlign: 'left' }}
              >
                {p.token0Symbol}/{p.token1Symbol} — {p.feeBps} bps
              </button>
            </li>
          ))}
        </ul>
        <button onClick={() => setStep('network')}>Back</button>
      </main>
    );
  }

  if (step === 'params') {
    return (
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h2>Strategy parameters</h2>
        <div style={{ marginBottom: 12 }}>
          <label>Range % </label>
          <input
            type="number"
            value={rangePercent}
            onChange={(e) => setRangePercent(e.target.value)}
            step="0.1"
            min="0.1"
          />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label>Strategy </label>
          <select
            value={strategyType}
            onChange={(e) => setStrategyType(e.target.value as 'simple' | 'avoid_il')}
          >
            <option value="simple">Simple rebalance</option>
            <option value="avoid_il">Avoid IL</option>
          </select>
        </div>
        {strategyType === 'avoid_il' && (
          <div style={{ marginBottom: 12 }}>
            <label>Avg asset price (optional) </label>
            <input
              type="number"
              value={avgAssetPrice}
              onChange={(e) => setAvgAssetPrice(e.target.value)}
              placeholder="optional"
            />
          </div>
        )}
        <div style={{ marginBottom: 12 }}>
          <label>Asset amount </label>
          <input
            type="string"
            value={assetAmount}
            onChange={(e) => setAssetAmount(e.target.value)}
            placeholder="0"
          />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label>Stable amount </label>
          <input
            type="string"
            value={stableAmount}
            onChange={(e) => setStableAmount(e.target.value)}
            placeholder="0"
          />
        </div>
        <button onClick={() => setStep('confirm')} style={{ marginRight: 8 }}>
          Next
        </button>
        <button onClick={() => setStep('pool')}>Back</button>
      </main>
    );
  }

  if (step === 'confirm') {
    const price = poolPrice?.price ?? null;
    return (
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h2>Confirm strategy</h2>
        <p>Pool: {selectedPool?.token0Symbol}/{selectedPool?.token1Symbol} ({selectedPool?.feeBps} bps)</p>
        <p>Range: {rangePercent}%</p>
        <p>Current price: {price != null ? price : '—'}</p>
        <p>Deposit: asset {assetAmount || '0'}, stable {stableAmount || '0'}</p>
        <button
          onClick={() => {
            if (!address || !selectedPoolId) return;
            // Token0 = asset (18 decimals), token1 = stable/USDC (6 decimals). Pass wei for batched approve+mint.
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
          disabled={createMutation.isPending || !address}
        >
          {createMutation.isPending ? 'Creating…' : 'Create strategy'}
        </button>
        <button onClick={() => setStep('params')} style={{ marginLeft: 8 }}>
          Back
        </button>
        {createMutation.isError && (
          <p style={{ color: 'red' }}>{(createMutation.error as Error).message}</p>
        )}
      </main>
    );
  }

  if (step === 'delegate') {
    return (
      <main style={{ padding: 16, fontFamily: 'system-ui' }}>
        <h2>Approve automated rebalancing</h2>
        <p>Allow the bot to rebalance this strategy when price leaves the range. You sign once; rebalances run automatically.</p>
        <button
          onClick={() => delegateMutation.mutate()}
          disabled={delegateMutation.isPending || !createdStrategyId}
        >
          {delegateMutation.isPending ? 'Saving…' : 'Approve automated rebalancing'}
        </button>
        <button onClick={() => { queryClient.invalidateQueries({ queryKey: ['positions', address] }); setStep('position'); }} style={{ marginLeft: 8 }}>
          Skip (view positions)
        </button>
        {delegateMutation.isError && (
          <p style={{ color: 'red' }}>{(delegateMutation.error as Error).message}</p>
        )}
      </main>
    );
  }

  // step === 'position'
  return (
    <main style={{ padding: 16, fontFamily: 'system-ui' }}>
      <h2>Positions</h2>
      {positions.length === 0 ? (
        <p>No strategies yet. Create one from the flow.</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {positions.map((s: {
            id: string;
            pool?: { token0Symbol: string; token1Symbol: string };
            rangePercent: number;
            strategyType: string;
            latestPosition?: { tokenId: string };
            metrics?: { depositValue: number | null; positionValue: number | null; fees: number | null; strategyPnl: number | null; holdBenchmark: number | null; pureIl: number | null; netVsHold: number | null };
          }) => (
            <li key={s.id} style={{ border: '1px solid #ccc', padding: 12, marginBottom: 8 }}>
              <p>Strategy {s.id.slice(0, 8)}… — {s.pool?.token0Symbol}/{s.pool?.token1Symbol}</p>
              <p>Range: {s.rangePercent}% | Type: {s.strategyType}</p>
              {s.latestPosition && <p>Position tokenId: {s.latestPosition.tokenId}</p>}
              {s.metrics && (
                <div style={{ marginTop: 8, fontSize: 14 }}>
                  <p>Deposit value: {s.metrics.depositValue != null ? s.metrics.depositValue : '—'}</p>
                  <p>Position value: {s.metrics.positionValue != null ? s.metrics.positionValue : '—'}</p>
                  <p>Fees: {s.metrics.fees != null ? s.metrics.fees : '—'}</p>
                  <p>Strategy PnL: {s.metrics.strategyPnl != null ? s.metrics.strategyPnl : '—'}</p>
                  <p>Hold benchmark: {s.metrics.holdBenchmark != null ? s.metrics.holdBenchmark : '—'}</p>
                  <p>Pure IL: {s.metrics.pureIl != null ? s.metrics.pureIl : '—'}</p>
                  <p>Net vs hold: {s.metrics.netVsHold != null ? s.metrics.netVsHold : '—'}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <button onClick={() => { setStep('connect'); setSelectedChainId(null); setSelectedPoolId(null); setSelectedPool(null); }}>
        Start over
      </button>
    </main>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSignMessage, useSendTransaction, useWaitForTransactionReceipt, useWalletClient, useSwitchChain, usePublicClient } from 'wagmi';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { parseUnits, formatUnits, type Chain, type WalletClient } from 'viem';
import {
  API_BASE,
  getHealth,
  getNetworks,
  getPools,
  getPoolPrice,
  getOpenPositions,
  getWalletSession,
  saveWalletSession,
  createStrategy,
  registerPosition,
  delegateStrategy,
  type DelegatePayload,
  rebalanceStrategy,
  claimFees,
  closePosition,
  stopTrackingStrategy,
  enableTracking,
  preflightAAGas,
} from '../lib/api';
import { ERC20_BALANCE_ABI } from '../lib/abis';
import { createBiconomySession } from '../lib/biconomySession';
import {
  getTicksForMint,
  getTicksForMintFromTicks,
  buildApproveCalldata,
  buildMintCalldata,
  buildDecreaseLiquidityCalldata,
  buildCollectCalldata,
  buildSwapCalldata,
  getSwapAmountForBalance,
  getSwapAmountForProportion,
  parseMintTokenIdFromReceipt,
  parseCollectAmountsFromReceipt,
} from '../lib/lpCalldata';
import { tickToPrice, priceToTick, getAmountsRatioForRange } from '@balancer-lp/shared';
import { NPM_POSITIONS_ABI } from '../lib/abis';
import { arbitrum, base, optimism, polygon } from 'viem/chains';

type Step = 'connect' | 'network' | 'pair' | 'fee' | 'params' | 'confirm' | 'doSwap' | 'mintPosition' | 'delegate';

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

const CHAIN_ID_TO_VIEM_CHAIN: Record<number, Chain> = {
  42161: arbitrum,
  8453: base,
  10: optimism,
  137: polygon,
};
function getViemChain(chainId: number): Chain {
  const chain = CHAIN_ID_TO_VIEM_CHAIN[chainId];
  if (!chain) throw new Error(`Unsupported chain for Biconomy session: ${chainId}`);
  return chain;
}

/** Gas overrides for L2 so the wallet does not use mainnet-style estimates. Values in wei. */
function getGasOverridesForChain(chainId: number): { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint } {
  switch (chainId) {
    case 8453: // Base — typical ~0.005 gwei; cap at 0.1 gwei so cost stays cents
      return { maxFeePerGas: BigInt(100_000_000), maxPriorityFeePerGas: BigInt(10_000_000) };
    case 42161: // Arbitrum
      return { maxFeePerGas: BigInt(200_000_000), maxPriorityFeePerGas: BigInt(10_000_000) };
    case 10: // Optimism
      return { maxFeePerGas: BigInt(200_000_000), maxPriorityFeePerGas: BigInt(10_000_000) };
    case 137: // Polygon
      return { maxFeePerGas: BigInt(500_000_000), maxPriorityFeePerGas: BigInt(50_000_000) };
    default:
      return {};
  }
}

/** Explicit gas limits so wallet does not over-estimate (e.g. use mainnet-style limits). */
const GAS_LIMIT_SWAP = BigInt(350_000);   // Uniswap V3 exactInputSingle
const GAS_LIMIT_MINT = BigInt(550_000);   // NPM.mint
/** Dust thresholds to avoid infinite "swap required" loop after near-perfect rebalance. */
const MIN_MEANINGFUL_SWAP_TOKEN0_WEI = BigInt(1_000_000_000_000); // 0.000001 token0 (18 decimals)
const MIN_MEANINGFUL_SWAP_TOKEN1_WEI = BigInt(1); // 0.000001 token1 (6 decimals)
const RATIO_SCALE = BigInt(1_000_000_000_000);
const POOL_SLOT0_ABI = [
  {
    type: 'function',
    name: 'slot0',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'observationIndex', type: 'uint16' },
      { name: 'observationCardinality', type: 'uint16' },
      { name: 'observationCardinalityNext', type: 'uint16' },
      { name: 'feeProtocol', type: 'uint8' },
      { name: 'unlocked', type: 'bool' },
    ],
  },
] as const;

function isMeaningfulSwapAmount(amountIn: bigint, swapToken0ForToken1: boolean): boolean {
  if (amountIn <= BigInt(0)) return false;
  return swapToken0ForToken1
    ? amountIn > MIN_MEANINGFUL_SWAP_TOKEN0_WEI
    : amountIn > MIN_MEANINGFUL_SWAP_TOKEN1_WEI;
}

function ratioToScaled(ratio: number): bigint | null {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio === Infinity) return null;
  return BigInt(Math.round(ratio * Number(RATIO_SCALE)));
}

function getRequiredStableForAssetWei(
  assetWei: bigint,
  ratioToken1PerToken0Scaled: bigint,
  isToken0Asset: boolean
): bigint {
  const dec18 = BigInt(10) ** BigInt(18);
  const dec6 = BigInt(10) ** BigInt(6);
  if (isToken0Asset) {
    return (assetWei * ratioToken1PerToken0Scaled * dec6) / (RATIO_SCALE * dec18);
  }
  return (assetWei * RATIO_SCALE * dec6) / (ratioToken1PerToken0Scaled * dec18);
}

function getRequiredAssetForStableWei(
  stableWei: bigint,
  ratioToken1PerToken0Scaled: bigint,
  isToken0Asset: boolean
): bigint {
  const dec18 = BigInt(10) ** BigInt(18);
  const dec6 = BigInt(10) ** BigInt(6);
  if (isToken0Asset) {
    return (stableWei * RATIO_SCALE * dec18) / (ratioToken1PerToken0Scaled * dec6);
  }
  return (stableWei * ratioToken1PerToken0Scaled * dec18) / (RATIO_SCALE * dec6);
}

/** Chain IDs where WETH is wrapped native ETH; we show native + WETH as available balance. */
const NATIVE_ETH_CHAIN_IDS = new Set([42161, 8453, 10]); // Arbitrum, Base, Optimism

type StrategyItem = {
  id: string;
  active?: boolean;
  pool?: {
    token0Symbol: string;
    token1Symbol: string;
    token0Address?: string;
    token1Address?: string;
    feeBps?: number;
    tickSpacing?: number;
    network?: { chainId: number; name?: string; nonfungiblePositionManagerAddress?: string; swapRouterAddress?: string | null };
  };
  rangePercent: number;
  tickRangeHalf?: number | null;
  strategyType: string;
  swapShareBps?: number | null;
  currentPrice?: number | null;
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

type OpenPositionItem = {
  trackingState: 'tracked' | 'untracked';
  chainId: number;
  tokenId: string;
  lowerTick: number;
  upperTick: number;
  currentPrice: number | null;
  lowerPrice: number;
  upperPrice: number;
  estimatedPositionValue: number | null;
  estimatedFeesValue: number | null;
  pool: {
    id: string;
    poolAddress: string;
    token0Address: string;
    token1Address: string;
    token0Symbol: string;
    token1Symbol: string;
    feeBps: number;
    tickSpacing: number;
    network: {
      chainId: number;
      name: string;
      nonfungiblePositionManagerAddress: string;
      swapRouterAddress?: string | null;
    };
  };
  strategy: StrategyItem | null;
};

type OpenPositionsResponse = {
  tracked: OpenPositionItem[];
  untracked: OpenPositionItem[];
  total: number;
};

function PositionCard({
  strategy,
  trackedPosition,
  onSuccess,
  onManualRebalance,
}: {
  strategy: StrategyItem;
  trackedPosition?: Pick<
    OpenPositionItem,
    'lowerTick' | 'upperTick' | 'lowerPrice' | 'upperPrice' | 'currentPrice'
  >;
  onSuccess: () => void;
  onManualRebalance?: (s: StrategyItem) => void;
}) {
  const t = useTranslations('positionCard');
  const fmt = (value: number | null | undefined, digits = 6) =>
    value == null || Number.isNaN(value)
      ? '—'
      : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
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
            title={t('stopTrackingTitle')}
            aria-label={t('stopTrackingAria')}
          >
            {stopTrackingMutation.isPending ? '…' : '🗑'}
          </button>
        ) : (
          <span className="trackingOffBadge" title={t('trackingDisabledTitle')}>{t('trackingDisabled')}</span>
        )}
      </div>
      <p className="textMuted">
        Range: ±{strategy.tickRangeHalf ?? 3} ticks | Type: {strategy.strategyType}
      </p>
      {!hasPosition && (
        <p className="textMuted" style={{ marginTop: 8 }}>
          {t('positionNotCreated')}
        </p>
      )}
      {strategy.latestPosition && (
        <p className="textMuted">{t('positionTokenId')} {strategy.latestPosition.tokenId}</p>
      )}
      {trackedPosition && (
        <>
          <p className="textMuted">
            Tick range: {trackedPosition.lowerTick} / {trackedPosition.upperTick}
          </p>
          <p className="textMuted">
            Position range: {fmt(trackedPosition.lowerPrice)} / {fmt(trackedPosition.upperPrice)}
          </p>
          <p className="textMuted">
            Current price: {fmt(trackedPosition.currentPrice)}
          </p>
        </>
      )}
      {strategy.metrics && (
        <div className="metrics">
          <p>{t('depositValue')} {strategy.metrics.depositValue != null ? strategy.metrics.depositValue : '—'}</p>
          <p>{t('positionValue')} {strategy.metrics.positionValue != null ? strategy.metrics.positionValue : '—'}</p>
          <p>{t('fees')} {strategy.metrics.fees != null ? strategy.metrics.fees : '—'}</p>
          <p>{t('strategyPnl')} {strategy.metrics.strategyPnl != null ? strategy.metrics.strategyPnl : '—'}</p>
          <p>{t('holdBenchmark')} {strategy.metrics.holdBenchmark != null ? strategy.metrics.holdBenchmark : '—'}</p>
          <p>{t('pureIl')} {strategy.metrics.pureIl != null ? strategy.metrics.pureIl : '—'}</p>
          <p>{t('netVsHold')} {strategy.metrics.netVsHold != null ? strategy.metrics.netVsHold : '—'}</p>
        </div>
      )}
      <div className="positionCardActions">
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => (onManualRebalance ? onManualRebalance(strategy) : rebalanceMutation.mutate())}
          disabled={!hasPosition || (onManualRebalance ? false : rebalanceMutation.isPending)}
        >
          {rebalanceMutation.isPending ? t('rebalancing') : t('manualRebalance')}
        </button>
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => claimFeesMutation.mutate()}
          disabled={!hasPosition || claimFeesMutation.isPending}
        >
          {claimFeesMutation.isPending ? t('claiming') : t('claimFees')}
        </button>
        <button
          type="button"
          className="btn btnSecondary"
          onClick={() => closePositionMutation.mutate()}
          disabled={!hasPosition || closePositionMutation.isPending}
        >
          {closePositionMutation.isPending ? t('closing') : t('closePosition')}
        </button>
      </div>
      {(rebalanceMutation.isError || claimFeesMutation.isError || closePositionMutation.isError || stopTrackingMutation.isError) && (
        <p className="textError">
          {(rebalanceMutation.error ?? claimFeesMutation.error ?? closePositionMutation.error ?? stopTrackingMutation.error) instanceof Error
            ? (rebalanceMutation.error ?? claimFeesMutation.error ?? closePositionMutation.error ?? stopTrackingMutation.error)!.message
            : t('actionFailed')}
        </p>
      )}
    </div>
  );
}

function UntrackedPositionCard({
  position,
  walletAddress,
  walletClient,
  switchChainAsync,
  onSuccess,
}: {
  position: OpenPositionItem;
  walletAddress?: string;
  walletClient?: WalletClient;
  switchChainAsync: ReturnType<typeof useSwitchChain>['switchChainAsync'];
  onSuccess: () => void;
}) {
  const t = useTranslations('openPositionsGroups');
  const enableTrackingMutation = useMutation({
    mutationFn: async () => {
      if (!walletAddress || !walletClient) {
        throw new Error(t('walletRequired'));
      }
      const chainId = position.chainId;
      const chain = getViemChain(chainId);
      if (switchChainAsync) await switchChainAsync({ chainId });
      const session = await createBiconomySession({
        chainId,
        chain,
        walletClient,
        npmAddress: position.pool.network.nonfungiblePositionManagerAddress,
        token0Address: position.pool.token0Address,
        token1Address: position.pool.token1Address,
        swapRouterAddress: position.pool.network.swapRouterAddress ?? undefined,
      });
      await preflightAAGas({
        chainId,
        walletAddress,
        smartAccountAddress: session.smartAccountAddress,
        requireSmartAccount: true,
      });
      return enableTracking({
        walletAddress,
        chainId: position.chainId,
        tokenId: position.tokenId,
        strategyType: position.strategy?.strategyType ?? 'swap_middle',
        rangePercent: position.strategy?.rangePercent ?? 1,
        tickRangeHalf: position.strategy?.tickRangeHalf ?? 3,
        swapShareBps: position.strategy?.swapShareBps ?? 5000,
        sessionData: session.sessionData,
        signersData: session.signersData,
        smartAccountAddress: session.smartAccountAddress,
      });
    },
    onSuccess,
  });
  const fmt = (value: number | null | undefined, digits = 4) =>
    value == null || Number.isNaN(value) ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });

  return (
    <div className="positionCard">
      <div className="positionCardHeader">
        <p>
          <strong>
            {position.pool.token0Symbol}/{position.pool.token1Symbol}
          </strong>{' '}
          <span className="textMuted">— #{position.tokenId}</span>
        </p>
        <label className="trackingSwitch">
          <input
            type="checkbox"
            checked={enableTrackingMutation.isSuccess}
            onChange={() => enableTrackingMutation.mutate()}
            disabled={enableTrackingMutation.isPending || enableTrackingMutation.isSuccess}
            aria-label={t('enableTracking')}
          />
          <span>{enableTrackingMutation.isPending ? t('enabling') : t('enableTracking')}</span>
        </label>
      </div>
      <p className="textMuted">{t('network')}: {position.pool.network.name} ({position.chainId})</p>
      <p className="textMuted">{t('tokenId')}: {position.tokenId}</p>
      <p className="textMuted">{t('priceRange')}: {fmt(position.lowerPrice, 6)} / {fmt(position.upperPrice, 6)}</p>
      <p className="textMuted">{t('currentPrice')}: {fmt(position.currentPrice, 6)}</p>
      <p className="textMuted">{t('positionValue')}: {fmt(position.estimatedPositionValue, 2)}</p>
      <p className="textMuted">{t('accruedFees')}: {fmt(position.estimatedFeesValue, 2)}</p>
      {enableTrackingMutation.isError && (
        <p className="textError">
          {enableTrackingMutation.error instanceof Error ? enableTrackingMutation.error.message : t('enableFailed')}
        </p>
      )}
      {enableTrackingMutation.isSuccess && (
        <p className="textMuted">{t('enabledSuccess')}</p>
      )}
    </div>
  );
}

export default function Home() {
  const t = useTranslations();
  const tOpenPositions = useTranslations('openPositionsGroups');
  const tActions = useTranslations('actions');
  const [isHydrated, setIsHydrated] = useState(false);
  const [step, setStep] = useState<Step>('connect');
  const [selectedChainId, setSelectedChainId] = useState<number | null>(null);
  const [selectedPairLabel, setSelectedPairLabel] = useState<string>('');
  const [selectedPair, setSelectedPair] = useState<{ asset: string; stable: string } | null>(null);
  const [selectedPoolId, setSelectedPoolId] = useState<string | null>(null);
  const [selectedPool, setSelectedPool] = useState<any>(null);
  const [rangePercent, setRangePercent] = useState<string>('1');
  const [tickRangeHalf, setTickRangeHalf] = useState<number>(3);
  const [strategyType, setStrategyType] = useState<'simple' | 'swap_middle' | 'avoid_il'>('swap_middle');
  const [swapSharePercent, setSwapSharePercent] = useState<number>(50);
  const [avgAssetPrice, setAvgAssetPrice] = useState<string>('');
  const [assetAmount, setAssetAmount] = useState<string>('');
  const [stableAmount, setStableAmount] = useState<string>('');
  const [createdStrategyId, setCreatedStrategyId] = useState<string | null>(null);
  const [positionCreatedOnSubmit, setPositionCreatedOnSubmit] = useState<boolean | null>(null);
  const [pendingAmount0Desired, setPendingAmount0Desired] = useState<string | null>(null);
  const [pendingAmount1Desired, setPendingAmount1Desired] = useState<string | null>(null);
  const [isSigningSession, setIsSigningSession] = useState(false);
  const [delegateError, setDelegateError] = useState<string | null>(null);

  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending: isConnectPending } = useConnect();
  const { disconnect } = useDisconnect();
  const queryClient = useQueryClient();
  const { data: walletClient } = useWalletClient();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const publicClient = usePublicClient();
  const [swapCompletedBeforeMint, setSwapCompletedBeforeMint] = useState(false);
  const [swapPending, setSwapPending] = useState(false);
  const [swapError, setSwapError] = useState<string | null>(null);
  const [paramsSwapError, setParamsSwapError] = useState<string | null>(null);
  const [mintPending, setMintPending] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [rebalancingStrategy, setRebalancingStrategy] = useState<StrategyItem | null>(null);
  const [rebalanceStatus, setRebalanceStatus] = useState('');

  useEffect(() => {
    setIsHydrated(true);
  }, []);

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
    enabled: !!selectedPool?.poolAddress && (step === 'confirm' || step === 'params' || step === 'doSwap' || step === 'mintPosition'),
  });
  const {
    data: openPositionsData,
    refetch: refetchOpenPositions,
    isFetching: openPositionsFetching,
  } = useQuery<OpenPositionsResponse>({
    queryKey: ['openPositions', address],
    queryFn: () => getOpenPositions(address!),
    enabled: !!address && step === 'connect',
  });
  const trackedPositions = openPositionsData?.tracked ?? [];
  const untrackedPositions = openPositionsData?.untracked ?? [];
  const {
    data: walletSession,
    refetch: refetchWalletSession,
    isPending: walletSessionLoading,
  } = useQuery({
    queryKey: ['walletSession', address],
    queryFn: () => getWalletSession(address!),
    enabled: !!address && step === 'connect',
  });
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
  const [signSessionError, setSignSessionError] = useState<string | null>(null);
  const { signMessageAsync, isPending: isSignPending } = useSignMessage();
  const saveSessionMutation = useMutation({
    mutationFn: saveWalletSession,
    onSuccess: (_data, variables) => {
      refetchWalletSession();
      if (variables.chainId != null) refetchWalletSessionChain();
    },
  });
  const hasAuthSignature = !!walletSession?.hasAuthSignature;
  const showSignSessionCard =
    isConnected &&
    step === 'connect' &&
    !signSkipped &&
    !hasAuthSignature &&
    !walletSessionLoading;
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
    refetch: refetchToken0Balance,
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
    refetch: refetchToken1Balance,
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
    onSuccess: (_data: { strategy: { id: string }; jobId: string; positionCreated?: boolean }) => {
      setCreatedStrategyId(_data.strategy.id);
      setPositionCreatedOnSubmit(_data.positionCreated ?? null);
    },
  });

  const delegateMutation = useMutation({
    mutationFn: (payload?: DelegatePayload) => delegateStrategy(createdStrategyId!, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['openPositions', address] });
      setStep('connect');
    },
  });

  const buildSimulatedSwapTx = async (params: {
    swapRouter: string;
    chainId: number;
    tokenIn: string;
    tokenOut: string;
    recipient: string;
    deadline: number;
    amountIn: bigint;
    preferredFee: number;
    zeroForOne: boolean;
  }): Promise<{ fee: number; swapData: string }> => {
    if (!publicClient || !address) throw new Error('Wallet is not ready for swap simulation');
    const feeCandidates = Array.from(new Set([params.preferredFee, ...FEE_TIERS]));
    let lastErr = 'Unknown simulation error';
    for (const fee of feeCandidates) {
      const swapData = buildSwapCalldata({
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        fee,
        routerAddress: params.swapRouter,
        recipient: params.recipient,
        deadline: params.deadline,
        amountIn: params.amountIn,
        amountOutMinimum: BigInt(1),
        zeroForOne: params.zeroForOne,
      });
      try {
        await publicClient.call({
          account: address as `0x${string}`,
          to: params.swapRouter as `0x${string}`,
          data: swapData as `0x${string}`,
        });
        return { fee, swapData };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`Swap simulation failed on Base for fee tiers ${feeCandidates.join(', ')}. ${lastErr}`);
  };

  const handleParamsSwapClick = async () => {
    const pool = selectedPool as { token0Address: string; token1Address: string; token0Symbol?: string; token1Symbol?: string; feeBps: number; tickSpacing: number; network: { chainId: number; swapRouterAddress?: string | null } } | null;
    if (!address || !pool?.network || !sendTransactionAsync || !publicClient || !selectedPair) return;
    const swapRouter = pool.network.swapRouterAddress;
    if (!swapRouter) {
      setParamsSwapError(t('paramsProportion.noRouter'));
      return;
    }
    const isToken0Asset = pool.token0Symbol === selectedPair.asset;
    const decimals0 = isToken0Asset ? 18 : 6;
    const decimals1 = isToken0Asset ? 6 : 18;
    const assetDecimals = 18;
    const stableDecimals = 6;
    const amount0 = isToken0Asset
      ? parseUnits(assetAmount || '0', assetDecimals)
      : parseUnits(stableAmount || '0', stableDecimals);
    const amount1 = isToken0Asset
      ? parseUnits(stableAmount || '0', stableDecimals)
      : parseUnits(assetAmount || '0', assetDecimals);
    const price = poolPrice?.price ?? 0;
    // poolPrice.price is already token1/token0 for the selected Uniswap pool.
    const priceToken1PerToken0 = price > 0 ? price : 0;
    const currentTick = priceToken1PerToken0 > 0 ? priceToTick(priceToken1PerToken0) : null;
    let swapToken0ForToken1: boolean;
    let amountIn: bigint;
    if (currentTick != null && price > 0 && pool.tickSpacing != null) {
      const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTick, tickRangeHalf, pool.tickSpacing);
      const ratio = getAmountsRatioForRange(priceToken1PerToken0, lowerTick, upperTick, 0, 0);
      if (Number.isFinite(ratio) && ratio > 0 && ratio !== Infinity) {
        const out = getSwapAmountForProportion(amount0, amount1, ratio, decimals0, decimals1, priceToken1PerToken0);
        swapToken0ForToken1 = out.swapToken0ForToken1;
        amountIn = out.amountIn;
      } else {
        const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
        swapToken0ForToken1 = out.swapToken0ForToken1;
        amountIn = out.amountIn;
      }
    } else {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
      swapToken0ForToken1 = out.swapToken0ForToken1;
      amountIn = out.amountIn;
    }
    const oneSidedDeposit = (amount0 === BigInt(0) && amount1 > BigInt(0)) || (amount0 > BigInt(0) && amount1 === BigInt(0));
    if (oneSidedDeposit && amountIn === BigInt(0)) {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price || 1, 5000);
      swapToken0ForToken1 = out.swapToken0ForToken1;
      amountIn = out.amountIn;
    }
    if (!isMeaningfulSwapAmount(amountIn, swapToken0ForToken1)) return;
    setParamsSwapError(null);
    setSwapPending(true);
    const chainId = pool.network.chainId;
    const deadline = Math.floor(Date.now() / 1000) + 1200;
    const gasOverrides = getGasOverridesForChain(chainId);
    try {
      if (switchChainAsync) await switchChainAsync({ chainId });
      const tokenIn = swapToken0ForToken1 ? pool.token0Address : pool.token1Address;
      const approveRouter = buildApproveCalldata(swapRouter, amountIn);
      const approveTxHash = await sendTransactionAsync({
        chainId,
        to: tokenIn as `0x${string}`,
        data: approveRouter as `0x${string}`,
        ...gasOverrides,
      });
      if (approveTxHash) {
        await publicClient.waitForTransactionReceipt({ hash: approveTxHash });
      }
      const simulated = await buildSimulatedSwapTx({
        swapRouter,
        chainId,
        tokenIn: swapToken0ForToken1 ? pool.token0Address : pool.token1Address,
        tokenOut: swapToken0ForToken1 ? pool.token1Address : pool.token0Address,
        recipient: address,
        deadline,
        amountIn,
        zeroForOne: swapToken0ForToken1,
        preferredFee: pool.feeBps,
      });
      const swapTxHash = await sendTransactionAsync({ chainId, to: swapRouter as `0x${string}`, data: simulated.swapData as `0x${string}`, gas: GAS_LIMIT_SWAP, ...gasOverrides });
      if (!swapTxHash) throw new Error('Swap transaction submitted but hash not received');
      await publicClient.waitForTransactionReceipt({ hash: swapTxHash });
      const [r0, r1] = await Promise.all([refetchToken0Balance(), refetchToken1Balance()]);
      const bal0 = r0?.data ?? BigInt(0);
      const bal1 = r1?.data ?? BigInt(0);
      if (isToken0Asset) {
        setAssetAmount(formatUnits(bal0, 18));
        setStableAmount(formatUnits(bal1, 6));
      } else {
        setAssetAmount(formatUnits(bal1, 18));
        setStableAmount(formatUnits(bal0, 6));
      }
    } catch (err) {
      setParamsSwapError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwapPending(false);
    }
  };

  if (step === 'connect') {
    if (!isHydrated) {
      return (
        <main className="app">
          <h1>{t('app.title')}</h1>
          <p className="textMuted">{t('app.subtitle')}</p>
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted" style={{ marginBottom: 16 }}>{t('connect.prompt')}</p>
          </div>
        </main>
      );
    }
    return (
      <main className="app">
        <h1>{t('app.title')}</h1>
        <p className="textMuted">{t('app.subtitle')}</p>
        {!isConnected ? (
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted" style={{ marginBottom: 16 }}>{t('connect.prompt')}</p>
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
        ) : walletSessionLoading ? (
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted">{t('signSession.checking')}</p>
          </div>
        ) : showSignSessionCard ? (
          <div className="card" style={{ marginTop: 24 }}>
            <h2 style={{ marginTop: 0 }}>{t('signSession.title')}</h2>
            <p className="textMuted" style={{ marginBottom: 16 }}>
              {t('signSession.description')}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                className="btn btnPrimary"
                disabled={isSignPending || saveSessionMutation.isPending}
                onClick={async () => {
                  if (!address) return;
                  setSignSessionError(null);
                  const message = `I authorize Balancer LP Bot to manage my positions.\nTimestamp: ${Date.now()}`;
                  try {
                    const signature = await signMessageAsync({ message });
                    await saveSessionMutation.mutateAsync({
                      walletAddress: address,
                      authMessage: message,
                      authSignature: signature,
                    });
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error(err);
                    setSignSessionError(msg);
                    saveSessionMutation.reset();
                  }
                }}
              >
                {isSignPending || saveSessionMutation.isPending ? t('signSession.signing') : t('signSession.button')}
              </button>
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => setSignSkipped(true)}
              >
                {t('skipForNow')}
              </button>
            </div>
            {(saveSessionMutation.isError || signSessionError) && (
              <p className="textError" style={{ marginTop: 12 }}>
                {(saveSessionMutation.error as Error)?.message ?? signSessionError}
              </p>
            )}
          </div>
        ) : rebalancingStrategy ? (
          <div className="card" style={{ marginTop: 24 }}>
            <h2 style={{ marginTop: 0 }}>{t('rebalance.title')}</h2>
            <p className="textMuted">{rebalancingStrategy.pool?.token0Symbol}/{rebalancingStrategy.pool?.token1Symbol} — {t('rebalance.range')} {rebalancingStrategy.rangePercent}%</p>
            <p><strong>{rebalanceStatus || '…'}</strong></p>
            <button
              type="button"
              className="btn btnGhost"
              onClick={() => { setRebalancingStrategy(null); setRebalanceStatus(''); }}
              disabled={rebalanceStatus === 'Done'}
            >
              {rebalanceStatus === 'Done' ? t('actions.back') : t('rebalance.cancel')}
            </button>
          </div>
        ) : (
          <>
            <div className="homeCenter">
              <button
                type="button"
                onClick={() => setStep('network')}
                className="btn btnPrimary btnCreatePosition"
              >
                {t('createPosition')}
              </button>
            </div>
            <section className="openPositionsSection">
              <div className="openPositionsHeader">
                <h2>{t('openPositions')}</h2>
                <button
                  type="button"
                  className="btn btnSecondary"
                  onClick={() => refetchOpenPositions()}
                  disabled={openPositionsFetching}
                >
                  {openPositionsFetching ? tOpenPositions('refreshing') : tOpenPositions('refresh')}
                </button>
              </div>
              {trackedPositions.length === 0 && untrackedPositions.length === 0 ? (
                <div className="card">
                  <p className="textMuted">{t('noPositions')}</p>
                </div>
              ) : (
                <>
                  <div className="positionsGroup">
                    <h3>{tOpenPositions('trackedTitle')}</h3>
                    {trackedPositions.length === 0 ? (
                      <div className="card">
                        <p className="textMuted">{tOpenPositions('trackedEmpty')}</p>
                      </div>
                    ) : (
                      <ul className="cardList">
                        {trackedPositions
                          .filter((item) => !!item.strategy)
                          .map((item) => (
                            <li key={`${item.chainId}-${item.tokenId}`}>
                              <PositionCard
                                strategy={item.strategy as StrategyItem}
                                trackedPosition={item}
                                onSuccess={() => queryClient.invalidateQueries({ queryKey: ['openPositions', address] })}
                                onManualRebalance={handleManualRebalance}
                              />
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>

                  <div className="positionsGroup">
                    <h3>{tOpenPositions('untrackedTitle')}</h3>
                    {untrackedPositions.length === 0 ? (
                      <div className="card">
                        <p className="textMuted">{tOpenPositions('untrackedEmpty')}</p>
                      </div>
                    ) : (
                      <ul className="cardList">
                        {untrackedPositions.map((item) => (
                          <li key={`${item.chainId}-${item.tokenId}`}>
                            <UntrackedPositionCard
                              position={item}
                              walletAddress={address}
                              walletClient={walletClient}
                              switchChainAsync={switchChainAsync}
                              onSuccess={() => queryClient.invalidateQueries({ queryKey: ['openPositions', address] })}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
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
        <h2>{t('network.select')}</h2>

        {healthQuery.isLoading && (
          <p className="textMuted">{t('network.checkingBackend')}</p>
        )}

        {apiUp && networksLoading && (
          <p className="textMuted">{t('network.loadingNetworks')}</p>
        )}

        {healthQuery.isError && (
          <div className="errorBox">
            <p>{t('network.backendUnavailable')}</p>
            <p className="textMuted" style={{ wordBreak: 'break-all' }}>{t('network.apiUrl')} {API_BASE}</p>
          </div>
        )}

        {apiUp && !networksLoading && networksError && (
          <div className="errorBox">
            <p>{t('network.failedToLoad')}</p>
            <p className="textMuted" style={{ wordBreak: 'break-all' }}>{t('network.apiUrl')} {API_BASE}</p>
            {networksError instanceof Error && (
              <p className="textMuted">{networksError.message}</p>
            )}
          </div>
        )}

        {apiUp && !networksLoading && !networksError && networks.length === 0 && (
          <p className="textMuted">{t('network.noNetworks')}</p>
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
                  {n.name} <span className="textMuted">({t('network.chainId')} {n.chainId})</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="actionsRow">
          {showRetry && (
            <button type="button" onClick={handleRetry} disabled={isRetrying} className="btn btnSecondary">
              {isRetrying ? tActions('retrying') : tActions('retry')}
            </button>
          )}
          <button type="button" onClick={() => setStep('connect')} className="btn btnGhost">
            {tActions('back')}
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
          <h2>{t('pair.select')}</h2>
          <p className="textMuted">{t('pair.checkingSession', { name: selectedNetworkName })}</p>
          <div className="actionsRow" style={{ marginTop: 16 }}>
            <button type="button" onClick={() => setStep('network')} className="btn btnGhost">
              {tActions('back')}
            </button>
          </div>
        </main>
      );
    }
    if (showChainSignCard) {
      return (
        <main className="app">
          <h2>{t('signSession.forNetwork', { name: selectedNetworkName })}</h2>
          <div className="card" style={{ marginTop: 24 }}>
            <p className="textMuted" style={{ marginBottom: 16 }}>
              {t('signSession.chainDescription')}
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
                {isSignPending || saveSessionMutation.isPending ? t('signSession.signing') : t('signSession.button')}
              </button>
              <button
                type="button"
                className="btn btnSecondary"
                onClick={() => setSignSkippedChains((prev) => [...prev, selectedChainId!])}
              >
                {t('skipForNow')}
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
              {tActions('back')}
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
          <h2>{t('pair.select')}</h2>
          <p className="textMuted">{t('pair.loadingPairs')}</p>
          <div className="actionsRow">
            <button type="button" onClick={() => setStep('network')} className="btn btnGhost">{tActions('back')}</button>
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
        <h2>{t('pair.select')}</h2>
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
          <p className="textMuted">{t('pair.noPairs')}</p>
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
            {tActions('back')}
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
        <h2>{t('fee.select')}</h2>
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
                  {feeBps} {t('fee.bps')} {pool ? '' : <span className="textMuted">({t('fee.notAvailable')})</span>}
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
            {tActions('back')}
          </button>
        </div>
      </main>
    );
  }

  if (step === 'params') {
    const poolForParams = selectedPool as { token0Symbol?: string; token1Symbol?: string; tickSpacing?: number; network?: { swapRouterAddress?: string | null } } | null;
    let paramsAmount0: bigint;
    let paramsAmount1: bigint;
    try {
      const isToken0Asset = selectedPair && poolForParams?.token0Symbol === selectedPair.asset;
      paramsAmount0 = isToken0Asset
        ? parseUnits(assetAmount || '0', 18)
        : parseUnits(stableAmount || '0', 6);
      paramsAmount1 = isToken0Asset
        ? parseUnits(stableAmount || '0', 6)
        : parseUnits(assetAmount || '0', 18);
    } catch {
      paramsAmount0 = BigInt(0);
      paramsAmount1 = BigInt(0);
    }
    const priceForParams = poolPrice?.price ?? 0;
    const isToken0AssetParams = !!(selectedPair && poolForParams?.token0Symbol === selectedPair.asset);
    const paramsDecimals0 = isToken0AssetParams ? 18 : 6;
    const paramsDecimals1 = isToken0AssetParams ? 6 : 18;
    // poolPrice.price is already token1/token0 (pool order).
    const priceToken1PerToken0Params = priceForParams > 0 ? priceForParams : 0;
    const currentTickParams = priceToken1PerToken0Params > 0 && poolForParams?.tickSpacing != null ? priceToTick(priceToken1PerToken0Params) : null;
    let paramsRatio: number = 0;
    let paramsAmountIn: bigint = BigInt(0);
    let paramsSwapToken0ForToken1 = false;
    if (currentTickParams != null && priceForParams > 0 && poolForParams?.tickSpacing != null) {
      const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTickParams, tickRangeHalf, poolForParams.tickSpacing);
      paramsRatio = getAmountsRatioForRange(priceToken1PerToken0Params, lowerTick, upperTick, 0, 0);
      if (Number.isFinite(paramsRatio) && paramsRatio > 0 && paramsRatio !== Infinity) {
        const out = getSwapAmountForProportion(paramsAmount0, paramsAmount1, paramsRatio, paramsDecimals0, paramsDecimals1, priceToken1PerToken0Params);
        paramsAmountIn = out.amountIn;
        paramsSwapToken0ForToken1 = out.swapToken0ForToken1;
      } else {
        const out = getSwapAmountForBalance(paramsAmount0, paramsAmount1, priceToken1PerToken0Params || priceForParams, 5000);
        paramsAmountIn = out.amountIn;
        paramsSwapToken0ForToken1 = out.swapToken0ForToken1;
      }
    } else if (paramsAmount0 > BigInt(0) || paramsAmount1 > BigInt(0)) {
      const out = getSwapAmountForBalance(paramsAmount0, paramsAmount1, priceToken1PerToken0Params || priceForParams, 5000);
      paramsAmountIn = out.amountIn;
      paramsSwapToken0ForToken1 = out.swapToken0ForToken1;
    }
    const oneSidedParams = (paramsAmount0 === BigInt(0) && paramsAmount1 > BigInt(0)) || (paramsAmount0 > BigInt(0) && paramsAmount1 === BigInt(0));
    if (oneSidedParams && paramsAmountIn === BigInt(0) && priceToken1PerToken0Params > 0) {
      const out = getSwapAmountForBalance(paramsAmount0, paramsAmount1, priceToken1PerToken0Params || 1, 5000);
      paramsAmountIn = out.amountIn;
      paramsSwapToken0ForToken1 = out.swapToken0ForToken1;
    }
    const paramsNeedsSwap = isMeaningfulSwapAmount(paramsAmountIn, paramsSwapToken0ForToken1);
    const paramsHasSwapRouter = !!poolForParams?.network?.swapRouterAddress;
    const paramsSwapTokenInSymbol = poolForParams && (paramsSwapToken0ForToken1 ? poolForParams.token0Symbol : poolForParams.token1Symbol);
    const paramsSwapTokenOutSymbol = poolForParams && (paramsSwapToken0ForToken1 ? poolForParams.token1Symbol : poolForParams.token0Symbol);
    const paramsSwapAmountFormatted = paramsNeedsSwap && poolForParams
      ? (paramsSwapToken0ForToken1 ? formatUnits(paramsAmountIn, 18) : formatUnits(paramsAmountIn, 6))
      : '';

    return (
      <main className="app">
        {selectedPairLabel && <p className="pairHeader">{selectedPairLabel}</p>}
        <h2>{t('params.title')}</h2>
        <div className="card">
          <div className="inputGroup">
            <label>{t('params.tickRangeHalf')}</label>
            <input
              type="number"
              value={tickRangeHalf}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                setTickRangeHalf(Number.isNaN(v) || v < 1 ? 1 : v);
              }}
              min={1}
            />
          </div>
          {selectedPool?.tickSpacing != null && poolPrice?.price != null && poolPrice.price > 0 && selectedPair && (
            <div className="inputGroup">
              <p className="textMuted" style={{ margin: 0 }}>
                {t('params.priceRange')}: {(() => {
                  const isToken0Asset = selectedPool.token0Symbol === selectedPair.asset;
                  const priceToken1PerToken0 = isToken0Asset ? poolPrice.price! : 1 / poolPrice.price!;
                  const currentTickForRange = priceToTick(priceToken1PerToken0);
                  const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTickForRange, tickRangeHalf, selectedPool.tickSpacing);
                  const stablePerAssetLower = tickToPrice(lowerTick);
                  const stablePerAssetUpper = tickToPrice(upperTick);
                  const minP = Math.min(stablePerAssetLower, stablePerAssetUpper);
                  const maxP = Math.max(stablePerAssetLower, stablePerAssetUpper);
                  const fmt = (n: number) => (n >= 0.01 ? n.toFixed(2) : n.toFixed(6));
                  return `${fmt(minP)} – ${fmt(maxP)} ${selectedPair.stable}/${selectedPair.asset}`;
                })()}
              </p>
            </div>
          )}
          {poolPrice?.price != null && (
            <div className="inputGroup">
              <p className="textMuted" style={{ margin: 0 }}>
                {t('confirm.currentPrice')} {poolPrice.price}
              </p>
            </div>
          )}
          {selectedPair && poolForParams && (paramsAmount0 > BigInt(0) || paramsAmount1 > BigInt(0)) && Number.isFinite(paramsRatio) && paramsRatio >= 0 && (
            <div className="inputGroup">
              <p className="textMuted" style={{ margin: 0 }}>
                {t('paramsProportion.targetRatio', { ratio: paramsRatio === Infinity ? '∞' : paramsRatio.toFixed(4), stable: selectedPair.stable, asset: selectedPair.asset })}
              </p>
              {paramsNeedsSwap && paramsSwapTokenInSymbol && paramsSwapTokenOutSymbol ? (
                <p style={{ margin: '4px 0 0 0' }}>
                  {t('paramsProportion.needSwap', { amount: paramsSwapAmountFormatted, tokenIn: paramsSwapTokenInSymbol, tokenOut: paramsSwapTokenOutSymbol })}
                </p>
              ) : (
                <p className="textMuted" style={{ margin: '4px 0 0 0' }}>{t('paramsProportion.proportionsOk')}</p>
              )}
              {paramsNeedsSwap && paramsHasSwapRouter && (
                <button
                  type="button"
                  className="btn btnSecondary"
                  style={{ marginTop: 8 }}
                  onClick={() => handleParamsSwapClick()}
                  disabled={swapPending}
                >
                  {swapPending ? t('doSwap.signing') : t('paramsProportion.swapButton')}
                </button>
              )}
              {paramsNeedsSwap && !paramsHasSwapRouter && (
                <p className="textError" style={{ marginTop: 8 }}>{t('paramsProportion.noRouter')}</p>
              )}
            </div>
          )}
          <div className="inputGroup">
            <label>{t('params.strategy')}</label>
            <p className="textMuted" style={{ margin: 0 }}>{t('params.strategySwapMiddle')}</p>
          </div>
          <div className="inputGroup">
            <label>{t('params.swapSharePercent')}</label>
            <p className="textMuted" style={{ margin: 0, marginBottom: 6 }}>{t('params.swapSharePercentHint')}</p>
            <input
              type="number"
              min={0}
              max={100}
              value={swapSharePercent}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (!Number.isNaN(v)) setSwapSharePercent(Math.max(0, Math.min(100, v)));
              }}
            />
          </div>
          {((assetAmount === '' || parseFloat(assetAmount || '0') === 0) && parseFloat(stableAmount || '0') > 0) ||
          ((stableAmount === '' || parseFloat(stableAmount || '0') === 0) && parseFloat(assetAmount || '0') > 0) ? (
            <p className="textMuted" style={{ marginTop: 8 }}>{t('params.oneSidedHint')}</p>
          ) : null}
          {false && strategyType === 'avoid_il' && (
            <div className="inputGroup">
              <label>{t('params.avgAssetPriceOptional')}</label>
              <input
                type="number"
                value={avgAssetPrice}
                onChange={(e) => setAvgAssetPrice(e.target.value)}
                placeholder={t('params.optional')}
              />
            </div>
          )}
          <div className="inputGroup">
            <label>{(selectedPairLabel === 'ETH/USDC' || selectedPairLabel === 'ETH/USDT') ? 'ETH' : (selectedPool?.token0Symbol ?? t('confirm.asset'))} {t('params.amount')}</label>
            <p className="textMuted" style={{ marginBottom: 6 }}>
              {t('params.balance')} {token0BalanceError ? '—' : token0BalanceLoading ? '…' : formatUnits(effectiveAssetBalanceWei, 18)}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="string"
                inputMode="decimal"
                value={assetAmount}
                onChange={(e) => {
                  const raw = e.target.value;
                  setParamsSwapError(null);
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
                  setParamsSwapError(null);
                  const assetWei = effectiveAssetBalanceWei;
                  setAssetAmount(formatUnits(assetWei, 18));
                  const ratioScaled = ratioToScaled(paramsRatio);
                  if (!ratioScaled) return;
                  const requiredStableWei = getRequiredStableForAssetWei(assetWei, ratioScaled, isToken0AssetParams);
                  const stableWeiToSet = token1BalanceWei != null && requiredStableWei > token1BalanceWei
                    ? token1BalanceWei
                    : requiredStableWei;
                  setStableAmount(formatUnits(stableWeiToSet, 6));
                }}
                disabled={token0BalanceError || (token0BalanceWei === undefined && !isWethPoolOnNativeEthChain) || effectiveAssetBalanceWei === BigInt(0)}
              >
                {t('params.max')}
              </button>
            </div>
            {(() => {
              try {
                if (assetAmount !== '' && parseUnits(assetAmount || '0', 18) > effectiveAssetBalanceWei) {
                  return <p className="textError" style={{ marginTop: 6 }}>{t('params.amountExceedsBalance')}</p>;
                }
              } catch {}
              return null;
            })()}
          </div>
          <div className="inputGroup">
            <label>{selectedPool?.token1Symbol ?? t('confirm.stable')} {t('params.amount')}</label>
            <p className="textMuted" style={{ marginBottom: 6 }}>
              {t('params.balance')} {token1BalanceError ? '—' : token1BalanceLoading ? '…' : formatUnits(token1BalanceWei ?? BigInt(0), 6)}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="string"
                inputMode="decimal"
                value={stableAmount}
                onChange={(e) => {
                  const raw = e.target.value;
                  setParamsSwapError(null);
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
                  if (token1BalanceWei === undefined) return;
                  setParamsSwapError(null);
                  const stableWei = token1BalanceWei;
                  setStableAmount(formatUnits(stableWei, 6));
                  const ratioScaled = ratioToScaled(paramsRatio);
                  if (!ratioScaled) return;
                  const requiredAssetWei = getRequiredAssetForStableWei(stableWei, ratioScaled, isToken0AssetParams);
                  const assetWeiToSet = requiredAssetWei > effectiveAssetBalanceWei
                    ? effectiveAssetBalanceWei
                    : requiredAssetWei;
                  setAssetAmount(formatUnits(assetWeiToSet, 18));
                }}
                disabled={token1BalanceError || token1BalanceWei === undefined || token1BalanceWei === BigInt(0)}
              >
                {t('params.max')}
              </button>
            </div>
            {(() => {
              try {
                if (token1BalanceWei != null && stableAmount !== '' && parseUnits(stableAmount || '0', 6) > token1BalanceWei) {
                  return <p className="textError" style={{ marginTop: 6 }}>{t('params.amountExceedsBalance')}</p>;
                }
              } catch {}
              return null;
            })()}
          </div>
        </div>
        {paramsSwapError && <p className="textError" style={{ marginTop: 12 }}>{paramsSwapError}</p>}
        <div className="actionsRow">
          <button
            type="button"
            onClick={() => {
              setParamsSwapError(null);
              setStep('confirm');
            }}
            className="btn btnPrimary"
            disabled={
              paramsNeedsSwap ||
              (() => {
                try {
                  if (assetAmount !== '' && parseUnits(assetAmount || '0', 18) > effectiveAssetBalanceWei) return true;
                  if (token1BalanceWei != null && stableAmount !== '' && parseUnits(stableAmount || '0', 6) > token1BalanceWei) return true;
                } catch {}
                return false;
              })()
            }
          >
            {tActions('next')}
          </button>
          <button type="button" onClick={() => setStep('fee')} className="btn btnGhost" disabled={swapPending}>{tActions('back')}</button>
        </div>
      </main>
    );
  }

  if (step === 'confirm') {
    const price = poolPrice?.price ?? null;
    return (
      <main className="app">
        <h2>{t('confirm.title')}</h2>
        <div className="card">
          <p><strong>{t('confirm.pool')}</strong> {(selectedPairLabel === 'ETH/USDC' || selectedPairLabel === 'ETH/USDT') ? 'ETH' : selectedPool?.token0Symbol}/{selectedPool?.token1Symbol} <span className="textMuted">({selectedPool?.feeBps} {t('fee.bps')})</span></p>
          <p><strong>{t('confirm.tickRange')}</strong> {tickRangeHalf}</p>
          {selectedPool?.tickSpacing != null && poolPrice?.price != null && poolPrice.price > 0 && selectedPair && (
            <p><strong>{t('params.priceRange')}</strong> {(() => {
              const isToken0Asset = selectedPool.token0Symbol === selectedPair.asset;
              const priceToken1PerToken0 = isToken0Asset ? poolPrice.price! : 1 / poolPrice.price!;
              const currentTickForRange = priceToTick(priceToken1PerToken0);
              const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTickForRange, tickRangeHalf, selectedPool.tickSpacing);
              const stablePerAssetLower = tickToPrice(lowerTick);
              const stablePerAssetUpper = tickToPrice(upperTick);
              const minP = Math.min(stablePerAssetLower, stablePerAssetUpper);
              const maxP = Math.max(stablePerAssetLower, stablePerAssetUpper);
              const fmt = (n: number) => (n >= 0.01 ? n.toFixed(2) : n.toFixed(6));
              return `${fmt(minP)} – ${fmt(maxP)} ${selectedPair.stable}/${selectedPair.asset}`;
            })()}</p>
          )}
          <p><strong>{t('confirm.currentPrice')}</strong> {price != null ? price : '—'}</p>
          <p><strong>{t('confirm.deposit')}</strong> {t('confirm.asset')} {assetAmount || '0'}, {t('confirm.stable')} {stableAmount || '0'}</p>
        </div>
        <div className="actionsRow">
          <button
            type="button"
            className="btn btnPrimary"
            onClick={() => {
              if (!address || !selectedPoolId || !selectedPool || !selectedPair) return;
              // Pool token order is by contract address (token0, token1). Map asset/stable amounts to amount0/amount1.
              const isToken0Asset = selectedPool.token0Symbol === selectedPair.asset;
              const assetDecimals = 18;
              const stableDecimals = 6;
              const amount0Wei = isToken0Asset
                ? parseUnits(assetAmount || '0', assetDecimals)
                : parseUnits(stableAmount || '0', stableDecimals);
              const amount1Wei = isToken0Asset
                ? parseUnits(stableAmount || '0', stableDecimals)
                : parseUnits(assetAmount || '0', assetDecimals);
              setPendingAmount0Desired(amount0Wei.toString());
              setPendingAmount1Desired(amount1Wei.toString());
              setStep('doSwap');
            }}
            disabled={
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
            {t('confirm.createStrategy')}
          </button>
          <button type="button" onClick={() => setStep('params')} className="btn btnGhost">{tActions('back')}</button>
        </div>
      </main>
    );
  }

  const handleMintPositionClick = async (opts?: { strategyId?: string; useWalletBalances?: boolean }) => {
    const strategyId = opts?.strategyId ?? createdStrategyId;
    const useWalletBalances = opts?.useWalletBalances ?? false;
    if (!address || !strategyId || !selectedPool?.network || !publicClient || !sendTransactionAsync) return;
    const pool = selectedPool as {
      poolAddress?: string;
      token0Address: string;
      token1Address: string;
      token0Symbol?: string;
      token1Symbol?: string;
      feeBps: number;
      tickSpacing: number;
      network: { chainId: number; nonfungiblePositionManagerAddress: string };
    };
    const chainId = pool.network.chainId;
    const npmAddress = pool.network.nonfungiblePositionManagerAddress;
    const price = poolPrice?.price ?? 0;
    const priceToken1PerToken0 = price > 0 ? price : 0;
    let currentTickForMint: number | null = null;
    if (pool.poolAddress) {
      try {
        const slot0 = await publicClient.readContract({
          address: pool.poolAddress as `0x${string}`,
          abi: POOL_SLOT0_ABI,
          functionName: 'slot0',
        });
        currentTickForMint = Number(slot0[1]);
      } catch {
        currentTickForMint = null;
      }
    }
    if (currentTickForMint == null && priceToken1PerToken0 > 0) {
      currentTickForMint = priceToTick(priceToken1PerToken0);
    }
    const { lowerTick, upperTick } =
      currentTickForMint != null
        ? getTicksForMintFromTicks(currentTickForMint, tickRangeHalf, pool.tickSpacing)
        : getTicksForMint(price, parseFloat(rangePercent) || 1, pool.tickSpacing, strategyType);
    const deadline = Math.floor(Date.now() / 1000) + 1200;
    const gasOverrides = getGasOverridesForChain(chainId);
    setMintError(null);
    setMintPending(true);
    try {
      if (switchChainAsync) await switchChainAsync({ chainId });
      let amount0: bigint;
      let amount1: bigint;
      if (useWalletBalances) {
        const [bal0, bal1] = await Promise.all([
          publicClient.readContract({ address: pool.token0Address as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
          publicClient.readContract({ address: pool.token1Address as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
        ]);
        amount0 = bal0;
        amount1 = bal1;
      } else {
        if (!pendingAmount0Desired || !pendingAmount1Desired) throw new Error('Missing amounts for mint');
        amount0 = BigInt(pendingAmount0Desired);
        amount1 = BigInt(pendingAmount1Desired);
      }
      let [walletToken0Balance, walletToken1Balance] = await Promise.all([
        publicClient.readContract({ address: pool.token0Address as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
        publicClient.readContract({ address: pool.token1Address as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
      ]);
      const token0Deficit = amount0 > walletToken0Balance ? amount0 - walletToken0Balance : BigInt(0);
      const canWrapNativeToWeth =
        token0Deficit > BigInt(0) &&
        pool.token0Symbol === 'WETH' &&
        NATIVE_ETH_CHAIN_IDS.has(chainId);
      if (canWrapNativeToWeth) {
        const nativeBalanceNow = await publicClient.getBalance({ address: address as `0x${string}` });
        if (nativeBalanceNow >= token0Deficit) {
          const wrapTxHash = await sendTransactionAsync({
            chainId,
            to: pool.token0Address as `0x${string}`,
            data: '0xd0e30db0', // WETH.deposit()
            value: token0Deficit,
            ...gasOverrides,
          });
          if (!wrapTxHash) throw new Error('WETH wrap tx submitted but hash not available');
          await publicClient.waitForTransactionReceipt({ hash: wrapTxHash });
          walletToken0Balance = await publicClient.readContract({
            address: pool.token0Address as `0x${string}`,
            abi: ERC20_BALANCE_ABI,
            functionName: 'balanceOf',
            args: [address],
          });
        }
      }
      if (amount0 > walletToken0Balance) amount0 = walletToken0Balance;
      if (amount1 > walletToken1Balance) amount1 = walletToken1Balance;
      if (amount0 <= BigInt(0) || amount1 <= BigInt(0)) {
        throw new Error('Insufficient token balances for dual-asset mint. Please rebalance amounts and swap.');
      }
      const approve0 = buildApproveCalldata(npmAddress, amount0);
      const approve1 = buildApproveCalldata(npmAddress, amount1);
      const mintData = buildMintCalldata({
        token0: pool.token0Address,
        token1: pool.token1Address,
        fee: pool.feeBps,
        tickLower: lowerTick,
        tickUpper: upperTick,
        amount0Desired: amount0,
        amount1Desired: amount1,
        recipient: address,
        deadline,
      });
      const approve0Hash = await sendTransactionAsync({
        chainId,
        to: pool.token0Address as `0x${string}`,
        data: approve0 as `0x${string}`,
        ...gasOverrides,
      });
      if (!approve0Hash) throw new Error('Approve token0 tx submitted but hash not available');
      await publicClient.waitForTransactionReceipt({ hash: approve0Hash });

      const approve1Hash = await sendTransactionAsync({
        chainId,
        to: pool.token1Address as `0x${string}`,
        data: approve1 as `0x${string}`,
        ...gasOverrides,
      });
      if (!approve1Hash) throw new Error('Approve token1 tx submitted but hash not available');
      await publicClient.waitForTransactionReceipt({ hash: approve1Hash });

      // Preflight simulation after approvals are mined so wallet won't flag mint as guaranteed revert.
      await publicClient.call({
        account: address as `0x${string}`,
        to: npmAddress as `0x${string}`,
        data: mintData as `0x${string}`,
      });

      const mintTxHash = await sendTransactionAsync({ chainId, to: npmAddress as `0x${string}`, data: mintData as `0x${string}`, gas: GAS_LIMIT_MINT, ...gasOverrides });
      if (!mintTxHash) throw new Error('Mint tx submitted but hash not available');
      const receipt = await publicClient.waitForTransactionReceipt({ hash: mintTxHash });
      const tokenId = parseMintTokenIdFromReceipt(receipt.logs, npmAddress);
      if (!tokenId) throw new Error('Could not read new position tokenId from mint tx');
      await registerPosition(strategyId, { tokenId, lowerTick, upperTick });
      queryClient.invalidateQueries({ queryKey: ['openPositions', address] });
      setStep('connect');
    } catch (err) {
      setMintError(err instanceof Error ? err.message : String(err));
    } finally {
      setMintPending(false);
    }
  };

  const handleDoSwapClick = async () => {
    if (!address || !selectedPool?.network || !pendingAmount0Desired || !pendingAmount1Desired || !sendTransactionAsync || !publicClient) return;
    const pool = selectedPool as { token0Address: string; token1Address: string; token0Symbol?: string; token1Symbol?: string; feeBps: number; tickSpacing: number; network: { chainId: number; swapRouterAddress?: string | null } };
    const swapRouter = pool.network.swapRouterAddress;
    if (!swapRouter) {
      setSwapError('Swap router not configured for this network');
      return;
    }
    const chainId = pool.network.chainId;
    const amount0 = BigInt(pendingAmount0Desired);
    const amount1 = BigInt(pendingAmount1Desired);
    const price = poolPrice?.price ?? 0;
    const isToken0Asset = !!(selectedPair && pool.token0Symbol === selectedPair.asset);
    const decimals0 = isToken0Asset ? 18 : 6;
    const decimals1 = isToken0Asset ? 6 : 18;
    const priceToken1PerToken0 = price > 0 ? price : 0;
    const currentTick = priceToken1PerToken0 > 0 ? priceToTick(priceToken1PerToken0) : null;
    let swapToken0ForToken1: boolean;
    let amountIn: bigint;
    if (currentTick != null && price > 0) {
      const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTick, tickRangeHalf, pool.tickSpacing);
      const ratio = getAmountsRatioForRange(priceToken1PerToken0, lowerTick, upperTick, 0, 0);
      if (Number.isFinite(ratio) && ratio > 0 && ratio !== Infinity) {
        const out = getSwapAmountForProportion(amount0, amount1, ratio, decimals0, decimals1, priceToken1PerToken0);
        swapToken0ForToken1 = out.swapToken0ForToken1;
        amountIn = out.amountIn;
      } else {
        const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
        swapToken0ForToken1 = out.swapToken0ForToken1;
        amountIn = out.amountIn;
      }
    } else {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
      swapToken0ForToken1 = out.swapToken0ForToken1;
      amountIn = out.amountIn;
    }
    const oneSidedDeposit = (amount0 === BigInt(0) && amount1 > BigInt(0)) || (amount0 > BigInt(0) && amount1 === BigInt(0));
    if (oneSidedDeposit && amountIn === BigInt(0)) {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price || 1, 5000);
      swapToken0ForToken1 = out.swapToken0ForToken1;
      amountIn = out.amountIn;
    }
    const createStrategyPayload = () =>
      address && selectedPoolId
        ? {
            walletAddress: address,
            poolId: selectedPoolId,
            rangePercent: parseFloat(rangePercent) || 1,
            tickRangeHalf,
            strategyType,
            swapShareBps: Math.round(swapSharePercent * 100),
            avgAssetPrice: avgAssetPrice ? parseFloat(avgAssetPrice) : undefined,
          }
        : null;

    if (amountIn === BigInt(0)) {
      setSwapError(null);
      const payload = createStrategyPayload();
      if (payload) {
        try {
          const created = await createMutation.mutateAsync(payload);
          await handleMintPositionClick({ strategyId: created.strategy.id, useWalletBalances: false });
        } catch (err) {
          setSwapError(err instanceof Error ? err.message : String(err));
        }
      }
      return;
    }
    setSwapError(null);
    setSwapPending(true);
    const deadline = Math.floor(Date.now() / 1000) + 1200;
    const gasOverrides = getGasOverridesForChain(chainId);
    try {
      if (switchChainAsync) await switchChainAsync({ chainId });
      const [balance0BeforeSwap, balance1BeforeSwap] = await Promise.all([
        publicClient.readContract({
          address: pool.token0Address as `0x${string}`,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address as `0x${string}`],
        }),
        publicClient.readContract({
          address: pool.token1Address as `0x${string}`,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address as `0x${string}`],
        }),
      ]);
      const tokenIn = swapToken0ForToken1 ? pool.token0Address : pool.token1Address;
      const approveRouter = buildApproveCalldata(swapRouter, amountIn);
      const approveTxHash = await sendTransactionAsync({
        chainId,
        to: tokenIn as `0x${string}`,
        data: approveRouter as `0x${string}`,
        ...gasOverrides,
      });
      if (approveTxHash) {
        await publicClient.waitForTransactionReceipt({ hash: approveTxHash });
      }
      const simulated = await buildSimulatedSwapTx({
        swapRouter,
        chainId,
        tokenIn: swapToken0ForToken1 ? pool.token0Address : pool.token1Address,
        tokenOut: swapToken0ForToken1 ? pool.token1Address : pool.token0Address,
        recipient: address,
        deadline,
        amountIn,
        zeroForOne: swapToken0ForToken1,
        preferredFee: pool.feeBps,
      });
      const swapTxHash = await sendTransactionAsync({ chainId, to: swapRouter as `0x${string}`, data: simulated.swapData as `0x${string}`, gas: GAS_LIMIT_SWAP, ...gasOverrides });
      if (!swapTxHash) throw new Error('Swap transaction submitted but hash not received');
      await publicClient.waitForTransactionReceipt({ hash: swapTxHash });
      const [balance0AfterSwap, balance1AfterSwap] = await Promise.all([
        publicClient.readContract({
          address: pool.token0Address as `0x${string}`,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address as `0x${string}`],
        }),
        publicClient.readContract({
          address: pool.token1Address as `0x${string}`,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address as `0x${string}`],
        }),
      ]);
      const spent0 = balance0BeforeSwap > balance0AfterSwap ? balance0BeforeSwap - balance0AfterSwap : BigInt(0);
      const spent1 = balance1BeforeSwap > balance1AfterSwap ? balance1BeforeSwap - balance1AfterSwap : BigInt(0);
      const received0 = balance0AfterSwap > balance0BeforeSwap ? balance0AfterSwap - balance0BeforeSwap : BigInt(0);
      const received1 = balance1AfterSwap > balance1BeforeSwap ? balance1AfterSwap - balance1BeforeSwap : BigInt(0);
      const adjustedAmount0 = swapToken0ForToken1
        ? (amount0 > spent0 ? amount0 - spent0 : BigInt(0)) + received0
        : amount0 + received0;
      const adjustedAmount1 = swapToken0ForToken1
        ? amount1 + received1
        : (amount1 > spent1 ? amount1 - spent1 : BigInt(0)) + received1;
      setPendingAmount0Desired(adjustedAmount0.toString());
      setPendingAmount1Desired(adjustedAmount1.toString());
      setSwapCompletedBeforeMint(true);
      const payload = createStrategyPayload();
      if (payload) {
        const created = await createMutation.mutateAsync(payload);
        await handleMintPositionClick({ strategyId: created.strategy.id, useWalletBalances: false });
      }
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwapPending(false);
    }
  };

  async function handleManualRebalance(strategy: StrategyItem) {
    const pool = strategy.pool;
    const pos = strategy.latestPosition;
    if (!address || !pool?.network?.nonfungiblePositionManagerAddress || !pos || !publicClient || !sendTransactionAsync) return;
    const npmAddress = pool.network.nonfungiblePositionManagerAddress;
    const chainId = pool.network.chainId;
    const tokenId = pos.tokenId;
    const price = strategy.currentPrice ?? 0;
    const rangePercent = strategy.rangePercent;
    const tickSpacing = pool.tickSpacing ?? 60;
    const feeBps = pool.feeBps ?? 3000;
    const token0 = pool.token0Address!;
    const token1 = pool.token1Address!;
    const swapRouter = pool.network.swapRouterAddress;
    setRebalancingStrategy(strategy);
    setRebalanceStatus('Switching chain…');
    try {
      if (switchChainAsync) await switchChainAsync({ chainId });
      setRebalanceStatus('Reading position…');
      const posData = await publicClient.readContract({
        address: npmAddress as `0x${string}`,
        abi: NPM_POSITIONS_ABI,
        functionName: 'positions',
        args: [BigInt(tokenId)],
      });
      const liquidity = posData[7];
      const deadline = Math.floor(Date.now() / 1000) + 1200;
      const gasOverrides = getGasOverridesForChain(chainId);
      setRebalanceStatus('Step 1/4: Sign decrease liquidity');
      await sendTransactionAsync({
        chainId,
        to: npmAddress as `0x${string}`,
        data: buildDecreaseLiquidityCalldata(BigInt(tokenId), liquidity, deadline) as `0x${string}`,
        ...gasOverrides,
      });
      setRebalanceStatus('Step 2/4: Sign collect');
      const collectHash = await sendTransactionAsync({
        chainId,
        to: npmAddress as `0x${string}`,
        data: buildCollectCalldata(BigInt(tokenId), address) as `0x${string}`,
        ...gasOverrides,
      });
      if (!collectHash) throw new Error('Collect tx failed');
      const collectReceipt = await publicClient.waitForTransactionReceipt({ hash: collectHash });
      const collected = parseCollectAmountsFromReceipt(collectReceipt.logs, npmAddress, tokenId);
      if (!collected) throw new Error('Could not read collected amounts');
      let amount0 = collected.amount0;
      let amount1 = collected.amount1;
      if (swapRouter && (amount0 > BigInt(0) || amount1 > BigInt(0))) {
        setRebalanceStatus('Step 3/4: Sign swap');
        const isToken0Asset = pool.token0Symbol === 'WETH' || pool.token0Symbol === 'WBTC';
        const priceToken1PerToken0 = price > 0 ? price : 0;
        const { swapToken0ForToken1, amountIn } = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
        if (amountIn > BigInt(0)) {
          const approveRouter = buildApproveCalldata(swapRouter, amountIn);
          await sendTransactionAsync({
            chainId,
            to: (swapToken0ForToken1 ? token0 : token1) as `0x${string}`,
            data: approveRouter as `0x${string}`,
            ...gasOverrides,
          });
          const simulated = await buildSimulatedSwapTx({
            swapRouter,
            chainId,
            tokenIn: swapToken0ForToken1 ? token0 : token1,
            tokenOut: swapToken0ForToken1 ? token1 : token0,
            recipient: address,
            deadline,
            amountIn,
            zeroForOne: swapToken0ForToken1,
            preferredFee: feeBps,
          });
          await sendTransactionAsync({ chainId, to: swapRouter as `0x${string}`, data: simulated.swapData as `0x${string}`, ...gasOverrides });
        }
        setRebalanceStatus('Reading balances…');
        const [bal0, bal1] = await Promise.all([
          publicClient.readContract({ address: token0 as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
          publicClient.readContract({ address: token1 as `0x${string}`, abi: ERC20_BALANCE_ABI, functionName: 'balanceOf', args: [address] }),
        ]);
        amount0 = bal0;
        amount1 = bal1;
      }
      setRebalanceStatus('Step 4/4: Sign mint');
      const { lowerTick, upperTick } = getTicksForMint(price, rangePercent, tickSpacing, strategy.strategyType as 'simple' | 'swap_middle' | 'avoid_il');
      const mintData = buildMintCalldata({
        token0,
        token1,
        fee: feeBps,
        tickLower: lowerTick,
        tickUpper: upperTick,
        amount0Desired: amount0,
        amount1Desired: amount1,
        recipient: address,
        deadline,
      });
      await sendTransactionAsync({ chainId, to: token0 as `0x${string}`, data: buildApproveCalldata(npmAddress, amount0) as `0x${string}`, ...gasOverrides });
      await sendTransactionAsync({ chainId, to: token1 as `0x${string}`, data: buildApproveCalldata(npmAddress, amount1) as `0x${string}`, ...gasOverrides });
      const mintHash = await sendTransactionAsync({ chainId, to: npmAddress as `0x${string}`, data: mintData as `0x${string}`, ...gasOverrides });
      if (!mintHash) throw new Error('Mint tx failed');
      const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintHash });
      const newTokenId = parseMintTokenIdFromReceipt(mintReceipt.logs, npmAddress);
      if (!newTokenId) throw new Error('Could not read new position tokenId');
      await registerPosition(strategy.id, { tokenId: newTokenId, lowerTick, upperTick });
      queryClient.invalidateQueries({ queryKey: ['openPositions', address] });
      setRebalanceStatus('Done');
      setRebalancingStrategy(null);
    } catch (err) {
      setRebalanceStatus(err instanceof Error ? err.message : String(err));
    }
  }

  const handleDelegateClick = async () => {
    if (!createdStrategyId) return;
    setDelegateError(null);
    const pool = selectedPool as {
      token0Address?: string;
      token1Address?: string;
      network?: { chainId: number; nonfungiblePositionManagerAddress: string; swapRouterAddress?: string | null };
    } | null;
    const canCreateSession =
      address &&
      pool?.network &&
      typeof pool.network.chainId === 'number' &&
      pool.network.nonfungiblePositionManagerAddress &&
      pool.token0Address &&
      pool.token1Address &&
      walletClient;

    if (canCreateSession) {
      try {
        setIsSigningSession(true);
        const chainId = pool.network!.chainId;
        const chain = getViemChain(chainId);
        if (switchChainAsync) await switchChainAsync({ chainId });
        const npmAddress = pool.network!.nonfungiblePositionManagerAddress;
        const token0Address = pool.token0Address!;
        const token1Address = pool.token1Address!;
        const result = await createBiconomySession({
          chainId,
          chain,
          walletClient,
          npmAddress,
          token0Address,
          token1Address,
          swapRouterAddress: pool.network!.swapRouterAddress ?? undefined,
        });
        await preflightAAGas({
          chainId,
          walletAddress: address ?? undefined,
          smartAccountAddress: result.smartAccountAddress,
          requireSmartAccount: true,
        });
        delegateMutation.mutate({
          sessionData: result.sessionData,
          signersData: result.signersData,
          smartAccountAddress: result.smartAccountAddress,
          amount0Desired: pendingAmount0Desired ?? undefined,
          amount1Desired: pendingAmount1Desired ?? undefined,
        });
        return;
      } catch (err) {
        console.error('Biconomy session creation failed', err);
        setDelegateError(
          err instanceof Error
            ? err.message
            : 'Failed to create Biconomy session. Delegation is blocked until session is created.'
        );
      } finally {
        setIsSigningSession(false);
      }
      return;
    }
    setDelegateError('Wallet or pool context is not ready for Biconomy session creation. Reconnect wallet and try again.');
  };

  if (step === 'doSwap') {
    const pool = selectedPool as { token0Address?: string; token1Address?: string; token0Symbol?: string; token1Symbol?: string; feeBps?: number; tickSpacing?: number; network?: { chainId: number; swapRouterAddress?: string | null } } | null;
    const amount0 = pendingAmount0Desired ? BigInt(pendingAmount0Desired) : BigInt(0);
    const amount1 = pendingAmount1Desired ? BigInt(pendingAmount1Desired) : BigInt(0);
    const price = poolPrice?.price ?? 0;
    const isToken0Asset = !!(selectedPair && pool?.token0Symbol === selectedPair.asset);
    const decimals0 = isToken0Asset ? 18 : 6;
    const decimals1 = isToken0Asset ? 6 : 18;
    const priceToken1PerToken0 = price > 0 ? price : 0;
    const currentTickForSwap = priceToken1PerToken0 > 0 && pool?.tickSpacing != null ? priceToTick(priceToken1PerToken0) : null;
    let amountIn: bigint;
    let swapToken0ForToken1: boolean;
    if (currentTickForSwap != null && price > 0 && pool?.tickSpacing != null) {
      const { lowerTick, upperTick } = getTicksForMintFromTicks(currentTickForSwap, tickRangeHalf, pool.tickSpacing);
      const ratio = getAmountsRatioForRange(priceToken1PerToken0, lowerTick, upperTick, 0, 0);
      if (Number.isFinite(ratio) && ratio > 0 && ratio !== Infinity) {
        const out = getSwapAmountForProportion(amount0, amount1, ratio, decimals0, decimals1, priceToken1PerToken0);
        amountIn = out.amountIn;
        swapToken0ForToken1 = out.swapToken0ForToken1;
      } else {
        const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
        amountIn = out.amountIn;
        swapToken0ForToken1 = out.swapToken0ForToken1;
      }
    } else {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price, 5000);
      amountIn = out.amountIn;
      swapToken0ForToken1 = out.swapToken0ForToken1;
    }
    const oneSidedDeposit = (amount0 === BigInt(0) && amount1 > BigInt(0)) || (amount0 > BigInt(0) && amount1 === BigInt(0));
    if (oneSidedDeposit && amountIn === BigInt(0)) {
      const out = getSwapAmountForBalance(amount0, amount1, priceToken1PerToken0 || price || 1, 5000);
      amountIn = out.amountIn;
      swapToken0ForToken1 = out.swapToken0ForToken1;
    }
    const needsSwap = amountIn > BigInt(0);
    const hasSwapRouter = !!pool?.network?.swapRouterAddress;
    const swapTokenInSymbol = pool && (swapToken0ForToken1 ? pool.token0Symbol : pool.token1Symbol);
    const swapTokenOutSymbol = pool && (swapToken0ForToken1 ? pool.token1Symbol : pool.token0Symbol);
    const swapAmountFormatted = needsSwap && pool
      ? (swapToken0ForToken1 ? formatUnits(amountIn, 18) : formatUnits(amountIn, 6))
      : '';
    return (
      <main className="app">
        <h2>{t('doSwap.title')}</h2>
        <div className="card">
          <p className="textMuted">{t('doSwap.description')}</p>
          {pool && (
            <p><strong>{pool.token0Symbol}/{pool.token1Symbol}</strong> {t('params.tickRangeHalf')}: {tickRangeHalf}</p>
          )}
          {hasSwapRouter && needsSwap && swapTokenInSymbol && swapTokenOutSymbol && (
            <p><strong>{t('doSwap.swapAction', { amount: swapAmountFormatted, tokenIn: swapTokenInSymbol, tokenOut: swapTokenOutSymbol })}</strong></p>
          )}
          {!hasSwapRouter && (
            <p className="textError">{t('doSwap.noRouter')}</p>
          )}
          {hasSwapRouter && !needsSwap && (
            <p className="textMuted">{t('doSwap.noSwapNeeded')}</p>
          )}
        </div>
        <div className="actionsRow">
          {hasSwapRouter && (
            <button
              type="button"
              className="btn btnPrimary"
              onClick={() => handleDoSwapClick()}
              disabled={swapPending || createMutation.isPending || mintPending || !address || !selectedPool?.network || !pendingAmount0Desired || !pendingAmount1Desired || (needsSwap && !publicClient)}
            >
              {swapPending
                ? t('doSwap.signing')
                : createMutation.isPending
                ? t('confirm.creating')
                : mintPending
                ? t('mintPosition.signing')
                : t('mintPosition.button')}
            </button>
          )}
          <button type="button" className="btn btnGhost" onClick={() => setStep('confirm')} disabled={swapPending || createMutation.isPending || mintPending}>
            {tActions('back')}
          </button>
        </div>
        {swapError && <p className="textError" style={{ marginTop: 12 }}>{swapError}</p>}
        {mintError && <p className="textError" style={{ marginTop: 12 }}>{mintError}</p>}
      </main>
    );
  }

  if (step === 'mintPosition') {
    const pool = selectedPool as { token0Address?: string; token1Address?: string; token0Symbol?: string; token1Symbol?: string; network?: { chainId: number; nonfungiblePositionManagerAddress: string } } | null;
    return (
      <main className="app">
        <h2>{t('mintPosition.title')}</h2>
        <div className="card">
          <p className="textMuted">{t('mintPosition.description')}</p>
          {pool && (
            <p><strong>{pool.token0Symbol}/{pool.token1Symbol}</strong> {t('confirm.tickRange')} {tickRangeHalf}</p>
          )}
        </div>
        <div className="actionsRow">
          <button
            type="button"
            className="btn btnPrimary"
            onClick={() => handleMintPositionClick()}
            disabled={mintPending || !address || !createdStrategyId || !selectedPool?.network || (!swapCompletedBeforeMint && (!pendingAmount0Desired || !pendingAmount1Desired))}
          >
            {mintPending ? t('mintPosition.signing') : t('mintPosition.button')}
          </button>
          <button
            type="button"
            className="btn btnGhost"
            onClick={() => {
              setCreatedStrategyId(null);
              setStep('doSwap');
            }}
            disabled={mintPending}
          >
            {tActions('back')}
          </button>
        </div>
        {mintError && <p className="textError" style={{ marginTop: 12 }}>{mintError}</p>}
      </main>
    );
  }

  if (step === 'delegate') {
    return (
      <main className="app">
        <h2>{t('delegate.title')}</h2>
        <div className="card">
          <p className="textMuted">
            {t('delegate.description')}
          </p>
          {positionCreatedOnSubmit === false && (
            <p className="textMuted" style={{ marginTop: 12 }}>
              {t('delegate.positionQueued')}
            </p>
          )}
        </div>
        <div className="actionsRow">
          <button
            type="button"
            className="btn btnPrimary"
            onClick={() => handleDelegateClick()}
            disabled={delegateMutation.isPending || isSigningSession || !createdStrategyId}
          >
            {isSigningSession ? t('delegate.signingSession') : delegateMutation.isPending ? t('delegate.saving') : t('delegate.approveButton')}
          </button>
          <button
            type="button"
            className="btn btnSecondary"
            onClick={() => { queryClient.invalidateQueries({ queryKey: ['openPositions', address] }); setStep('connect'); }}
          >
            {t('delegate.skipViewPositions')}
          </button>
        </div>
        {delegateMutation.isError && (
          <p className="textError">{(delegateMutation.error as Error).message}</p>
        )}
        {delegateError && <p className="textError">{delegateError}</p>}
      </main>
    );
  }

  return null;
}

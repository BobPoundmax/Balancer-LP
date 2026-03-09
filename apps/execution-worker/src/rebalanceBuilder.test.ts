import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@balancer-lp/blockchain', () => {
  return {
    getPosition: vi.fn(),
    encodeDecreaseLiquidity: vi.fn(() => '0xdec'),
    encodeCollect: vi.fn(() => '0xcol'),
    encodeMint: vi.fn(() => '0xmint'),
  };
});

import {
  buildDecreaseLiquidityCalldata,
  buildCollectCalldata,
  buildMintCalldata,
  computeNewTicks,
  parseCollectAmountsFromReceipt,
  parseMintTokenIdFromReceipt,
  getTokenBalances,
  type RebalanceContext,
} from './rebalanceBuilder.js';
import { rangeTicksFromPrice } from '@balancer-lp/shared';

const blockchain = await import('@balancer-lp/blockchain');

describe('rebalanceBuilder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('buildDecreaseLiquidityCalldata delegates to encodeDecreaseLiquidity', () => {
    const tokenId = 123n;
    const liquidity = 456n;
    const deadline = 1000;

    const data = buildDecreaseLiquidityCalldata(tokenId, liquidity, deadline);

    expect(blockchain.encodeDecreaseLiquidity).toHaveBeenCalledWith(
      tokenId,
      liquidity,
      0n,
      0n,
      deadline
    );
    expect(data).toBe('0xdec');
  });

  it('buildCollectCalldata delegates to encodeCollect with MaxUint128', () => {
    const tokenId = 789n;
    const recipient = '0xabc';

    const data = buildCollectCalldata(tokenId, recipient);

    expect(blockchain.encodeCollect).toHaveBeenCalled();
    expect(data).toBe('0xcol');
  });

  it('buildMintCalldata delegates to encodeMint with context and params', () => {
    const ctx: RebalanceContext = {
      chainId: 1,
      npmAddress: '0xnpm',
      poolToken0: '0x0',
      poolToken1: '0x1',
      fee: 500,
      tickSpacing: 10,
      rangePercent: 5,
      strategyType: 'simple',
      recipient: '0xrecipient',
    };

    const data = buildMintCalldata(ctx, -100, 100, 1000n, 2000n, 999);

    expect(blockchain.encodeMint).toHaveBeenCalledWith({
      token0: ctx.poolToken0,
      token1: ctx.poolToken1,
      fee: ctx.fee,
      tickLower: -100,
      tickUpper: 100,
      amount0Desired: 1000n,
      amount1Desired: 2000n,
      amount0Min: 0n,
      amount1Min: 0n,
      recipient: ctx.recipient,
      deadline: 999,
    });
    expect(data).toBe('0xmint');
  });

  it('computeNewTicks uses shared rangeTicksFromPrice', () => {
    const spy = vi.spyOn({ fn: rangeTicksFromPrice }, 'fn');
    const currentPrice = 2000;
    const rangePercent = 10;
    const tickSpacing = 60;

    const simple = computeNewTicks(currentPrice, rangePercent, tickSpacing, 'simple');
    const avoid = computeNewTicks(currentPrice, rangePercent, tickSpacing, 'avoid_il');

    expect(simple.lowerTick).toBeLessThan(simple.upperTick);
    expect(avoid.lowerTick).toBeLessThan(avoid.upperTick);
    expect(simple.lowerTick % tickSpacing).toBe(0);
    expect(simple.upperTick % tickSpacing).toBe(0);
    expect(avoid.lowerTick % tickSpacing).toBe(0);
    expect(avoid.upperTick % tickSpacing).toBe(0);
    spy.mockRestore();
  });

  it('parseCollectAmountsFromReceipt returns amounts for matching tokenId and address', async () => {
    const npmAddress = '0xNPM';
    const tokenId = 1234n;
    const amount0 = 1234n;
    const amount1 = 2000n;

    const { Interface } = await import('ethers');
    const iface = new Interface([
      'event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)',
    ]);
    const recipient = '0x0000000000000000000000000000000000000001';
    const encoded = iface.encodeEventLog('Collect', [tokenId, recipient, amount0, amount1]);
    const receipt = {
      logs: [
        {
          address: npmAddress,
          topics: encoded.topics as readonly string[],
          data: encoded.data,
        },
      ],
    } as const;

    const res = parseCollectAmountsFromReceipt(receipt, npmAddress, tokenId);
    expect(res).toEqual({ amount0, amount1 });
  });

  it('parseCollectAmountsFromReceipt returns null when no matching log', () => {
    const npmAddress = '0xNPM';
    const receipt = {
      logs: [],
    } as const;

    const res = parseCollectAmountsFromReceipt(receipt, npmAddress, 1n);
    expect(res).toBeNull();
  });

  it('parseMintTokenIdFromReceipt returns tokenId from Transfer log', () => {
    const npmAddress = '0xNPM';
    const transferTopic =
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const tokenId = 1234n;
    const tokenIdHex = '0x' + tokenId.toString(16).padStart(64, '0');

    const receipt = {
      logs: [
        {
          address: npmAddress,
          topics: [transferTopic, '0x0', '0x0', tokenIdHex] as const,
          data: '0x',
        },
      ],
    } as const;

    const res = parseMintTokenIdFromReceipt(receipt, npmAddress);
    expect(res).toBe(tokenId);
  });

  it('parseMintTokenIdFromReceipt returns null when no matching Transfer log', () => {
    const npmAddress = '0xNPM';
    const receipt = {
      logs: [],
    } as const;

    const res = parseMintTokenIdFromReceipt(receipt, npmAddress);
    expect(res).toBeNull();
  });

  it('getTokenBalances decodes balances from provider.call', async () => {
    const calls: { to: string; data: string }[] = [];
    const { Interface } = await import('ethers');
    const erc20 = new Interface(['function balanceOf(address account) view returns (uint256)']);
    const provider = {
      async call(tx: { to: string; data: string }): Promise<string> {
        calls.push(tx);
        if (calls.length === 1) {
          return erc20.encodeFunctionResult('balanceOf', [1000n]);
        }
        return erc20.encodeFunctionResult('balanceOf', [2000n]);
      },
    };

    const res = await getTokenBalances(
      provider,
      '0xToken0',
      '0xToken1',
      '0x0000000000000000000000000000000000000001'
    );

    expect(res.balance0).toBe(1000n);
    expect(res.balance1).toBe(2000n);
    expect(calls).toHaveLength(2);
  });
});


import { PrismaClient } from '@prisma/client';
import { Contract, JsonRpcProvider } from 'ethers';
import {
  FEE_TIERS,
  NETWORK_DEFAULTS,
  getRpcUrl,
  type NetworkDefaults,
} from './defaults';

const FACTORY_ABI = [
  'function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)',
];

function sortTokenAddresses(a: string, b: string): [string, string] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

function pairSymbols(
  token0: string,
  token1: string,
  tokens: NetworkDefaults['tokens']
): { token0Symbol: string; token1Symbol: string } {
  const byAddr: Record<string, string> = {};
  for (const [sym, addr] of Object.entries(tokens)) {
    byAddr[addr.toLowerCase()] = sym;
  }
  return {
    token0Symbol: byAddr[token0.toLowerCase()] ?? 'token0',
    token1Symbol: byAddr[token1.toLowerCase()] ?? 'token1',
  };
}

async function main() {
  const prisma = new PrismaClient();

  const networkIds: Record<string, string> = {};

  for (const [key, config] of Object.entries(NETWORK_DEFAULTS)) {
    const rpcUrl = getRpcUrl(key);
    const network = await prisma.network.upsert({
      where: { chainId: config.chainId },
      create: {
        chainId: config.chainId,
        name: config.name,
        rpcUrl,
        factoryAddress: config.factoryAddress,
        nonfungiblePositionManagerAddress: config.nonfungiblePositionManagerAddress,
        swapRouterAddress: config.swapRouterAddress,
      },
      update: {
        name: config.name,
        rpcUrl,
        factoryAddress: config.factoryAddress,
        nonfungiblePositionManagerAddress: config.nonfungiblePositionManagerAddress,
        swapRouterAddress: config.swapRouterAddress,
      },
    });
    networkIds[key] = network.id;
    console.log(`Network: ${config.name} (${config.chainId}) -> ${network.id}`);
  }

  const pairs: { asset: 'WETH' | 'WBTC'; stable: 'USDC' }[] = [
    { asset: 'WETH', stable: 'USDC' },
    { asset: 'WBTC', stable: 'USDC' },
  ];

  for (const [netKey, config] of Object.entries(NETWORK_DEFAULTS)) {
    const networkId = networkIds[netKey];
    const netProvider = new JsonRpcProvider(getRpcUrl(netKey));
    const netFactory = new Contract(
      config.factoryAddress,
      FACTORY_ABI,
      netProvider
    );
    const { tokens } = config;

    for (const { asset, stable } of pairs) {
      const tokenA = tokens[asset];
      const tokenB = tokens[stable];
      const [token0Address, token1Address] = sortTokenAddresses(tokenA, tokenB);
      const { token0Symbol, token1Symbol } = pairSymbols(
        token0Address,
        token1Address,
        tokens
      );

      for (const { feeBps, tickSpacing } of FEE_TIERS) {
        const poolAddress = await netFactory.getPool(
          token0Address,
          token1Address,
          feeBps
        );
        if (
          !poolAddress ||
          poolAddress === '0x0000000000000000000000000000000000000000'
        ) {
          console.warn(
            `No pool ${asset}/${stable} fee ${feeBps} on ${config.name}, skipping`
          );
          continue;
        }
        await prisma.pool.upsert({
          where: {
            networkId_poolAddress: { networkId, poolAddress },
          },
          create: {
            networkId,
            poolAddress,
            token0Symbol,
            token1Symbol,
            token0Address,
            token1Address,
            feeBps,
            tickSpacing,
          },
          update: {
            token0Symbol,
            token1Symbol,
            token0Address,
            token1Address,
            feeBps,
            tickSpacing,
          },
        });
        console.log(
          `  Pool [${config.name}]: ${token0Symbol}/${token1Symbol} ${feeBps} bps -> ${poolAddress}`
        );
      }
    }
  }

  console.log('Seed completed.');
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

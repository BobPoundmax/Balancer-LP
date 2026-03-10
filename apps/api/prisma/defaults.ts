/**
 * Default RPC URLs and chain config (in repo).
 * Override via env: ARBITRUM_RPC_URL, BASE_RPC_URL, OPTIMISM_RPC_URL, POLYGON_RPC_URL.
 */

export const FEE_TIERS = [
  { feeBps: 500, tickSpacing: 10 },
  { feeBps: 3000, tickSpacing: 60 },
  { feeBps: 10000, tickSpacing: 200 },
] as const;

export interface NetworkDefaults {
  chainId: number;
  name: string;
  defaultRpcUrl: string;
  factoryAddress: string;
  nonfungiblePositionManagerAddress: string;
  swapRouterAddress: string | null;
  tokens: {
    WETH: string;
    USDC: string;
    WBTC: string;
    USDT?: string; // optional; not all networks have USDT pool
  };
}

export const NETWORK_DEFAULTS: Record<string, NetworkDefaults> = {
  arbitrum: {
    chainId: 42161,
    name: 'Arbitrum',
    defaultRpcUrl: 'https://arb1.arbitrum.io/rpc',
    factoryAddress: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    nonfungiblePositionManagerAddress: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
    swapRouterAddress: '0xE592427A0AEce92De3Edee1F18E0157C05861564',
    tokens: {
      WETH: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
      USDC: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      WBTC: '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f',
      USDT: '0xFd086bC7CD5C481DCC9C85E478A1C0b69FCbb9',
    },
  },
  base: {
    chainId: 8453,
    name: 'Base',
    defaultRpcUrl: 'https://mainnet.base.org',
    factoryAddress: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
    nonfungiblePositionManagerAddress: '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1',
    swapRouterAddress: '0x2626664c2603336E57B271c5C0b26F421741e481',
    tokens: {
      WETH: '0x4200000000000000000000000000000000000006',
      USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      WBTC: '0x1ceA84203673764244E05693e42E6Ace62bE9BA5',
      USDT: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2',
    },
  },
  optimism: {
    chainId: 10,
    name: 'Optimism',
    defaultRpcUrl: 'https://mainnet.optimism.io',
    factoryAddress: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    nonfungiblePositionManagerAddress: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
    swapRouterAddress: '0xE592427A0AEce92De3Edee1F18E0157C05861564',
    tokens: {
      WETH: '0x4200000000000000000000000000000000000006',
      USDC: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
      WBTC: '0x68f180fcce6836688e9084f035309e29bf0a2095',
      USDT: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58',
    },
  },
  polygon: {
    chainId: 137,
    name: 'Polygon',
    defaultRpcUrl: 'https://polygon-rpc.com',
    factoryAddress: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    nonfungiblePositionManagerAddress: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
    swapRouterAddress: '0xE592427A0AEce92De3Edee1F18E0157C05861564',
    tokens: {
      WETH: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619',
      USDC: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      WBTC: '0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6',
      USDT: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    },
  },
};

const RPC_ENV_KEYS: Record<string, string> = {
  arbitrum: 'ARBITRUM_RPC_URL',
  base: 'BASE_RPC_URL',
  optimism: 'OPTIMISM_RPC_URL',
  polygon: 'POLYGON_RPC_URL',
};

export function getRpcUrl(key: string): string {
  const envKey = RPC_ENV_KEYS[key];
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  return NETWORK_DEFAULTS[key].defaultRpcUrl;
}

import { Contract, Provider } from 'ethers';
import { UNISWAP_V3_FACTORY_ABI } from './abis/factory.js';

/**
 * Returns the Uniswap V3 pool address for the given token pair and fee tier.
 *
 * @param provider - ethers Provider (e.g. JsonRpcProvider)
 * @param factoryAddress - Uniswap V3 Factory contract address
 * @param tokenA - Address of one token (order does not matter)
 * @param tokenB - Address of the other token
 * @param fee - Fee tier in hundredths of a bip (e.g. 500 = 0.05%, 3000 = 0.3%, 10000 = 1%)
 * @returns Pool contract address, or zero address if the pool does not exist
 */
export async function getPool(
  provider: Provider,
  factoryAddress: string,
  tokenA: string,
  tokenB: string,
  fee: number
): Promise<string> {
  const factory = new Contract(factoryAddress, UNISWAP_V3_FACTORY_ABI, provider);
  return factory.getPool(tokenA, tokenB, fee) as Promise<string>;
}

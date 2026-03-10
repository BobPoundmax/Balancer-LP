/**
 * Biconomy adapter for ExecutionProvider.
 * Uses Biconomy Smart Account with session key: session must be created in-app and stored
 * (e.g. via SessionFileStorage). Worker creates a session smart account client per (chainId, accountAddress)
 * and submits real transactions via the bundler.
 *
 * Env: per-network ARBITRUM_BUNDLER_URL, BASE_BUNDLER_URL, OPTIMISM_BUNDLER_URL, POLYGON_BUNDLER_URL;
 * or single BUNDLER_URL / BICONOMY_BUNDLER_URL as fallback for any chain.
 * Optional: BICONOMY_PAYMASTER_URL, BICONOMY_SESSION_STORAGE_PATH.
 */

import { SessionFileStorage } from '@biconomy/session-file-storage';
import type { ExecutionProvider, TransactionRequest } from './ExecutionProvider.js';
import { StubExecutionProvider } from './ExecutionProvider.js';

const CHAIN_BUNDLER_ENV: Record<number, string> = {
  42161: 'ARBITRUM_BUNDLER_URL',
  8453: 'BASE_BUNDLER_URL',
  10: 'OPTIMISM_BUNDLER_URL',
  137: 'POLYGON_BUNDLER_URL',
};

function getBundlerUrlForChain(chainId: number): string | undefined {
  const envKey = CHAIN_BUNDLER_ENV[chainId];
  const perChain = envKey ? process.env[envKey] : undefined;
  if (perChain) return perChain;
  return process.env.BUNDLER_URL ?? process.env.BICONOMY_BUNDLER_URL ?? undefined;
}

function hasAnyBundlerUrl(): boolean {
  if (process.env.BUNDLER_URL || process.env.BICONOMY_BUNDLER_URL) return true;
  return Object.values(CHAIN_BUNDLER_ENV).some((envKey) => process.env[envKey]);
}

const paymasterUrl =
  process.env.BICONOMY_PAYMASTER_URL ?? undefined;
const sessionStoragePath = process.env.BICONOMY_SESSION_STORAGE_PATH;

export function createBiconomyOrStubProvider(): ExecutionProvider {
  if (hasAnyBundlerUrl()) {
    console.log('[Biconomy] Bundler URL(s) present; using Biconomy adapter (real SDK)');
    return new BiconomyExecutionProvider();
  }
  return new StubExecutionProvider();
}

/** Cache key for session smart account client (chainId + accountAddress) */
function clientCacheKey(chainId: number, accountAddress: string): string {
  return `${chainId}:${accountAddress.toLowerCase()}`;
}

/** Session smart account instance: sendTransaction (single or batch) then waitForTxHash */
interface SessionSmartAccount {
  sendTransaction(
    txOrTxs:
      | { to: `0x${string}`; data: `0x${string}`; value?: bigint }
      | { to: `0x${string}`; data: `0x${string}`; value?: bigint }[]
  ): Promise<{
    waitForTxHash(): Promise<{ transactionHash: string }>;
  }>;
}

class BiconomyExecutionProvider implements ExecutionProvider {
  private stub = new StubExecutionProvider();
  /** Cache of session smart account per (chainId, accountAddress) */
  private clientCache = new Map<string, SessionSmartAccount>();

  private getSessionStorage(accountAddress: string): SessionFileStorage {
    const hexAddress = accountAddress as `0x${string}`;
    if (sessionStoragePath) {
      return new SessionFileStorage(hexAddress, sessionStoragePath);
    }
    return new SessionFileStorage(hexAddress);
  }

  private async getOrCreateClient(chainId: number, accountAddress: string): Promise<SessionSmartAccount> {
    const key = clientCacheKey(chainId, accountAddress);
    let client = this.clientCache.get(key);
    if (client) return client;

    const bundlerUrl = getBundlerUrlForChain(chainId);
    if (!bundlerUrl) {
      const envKey = CHAIN_BUNDLER_ENV[chainId] ?? 'BUNDLER_URL';
      throw new Error(`No Biconomy bundler URL for chain ${chainId}. Set ${envKey} in .env`);
    }

    const biconomy = await import('@biconomy/account');
    const createSessionSmartAccountClient = (biconomy as { createSessionSmartAccountClient?: (config: unknown, session: unknown) => Promise<SessionSmartAccount> })
      .createSessionSmartAccountClient;
    if (!createSessionSmartAccountClient) {
      throw new Error('@biconomy/account did not export createSessionSmartAccountClient');
    }
    const config = {
      accountAddress: accountAddress as `0x${string}`,
      bundlerUrl,
      paymasterUrl,
      chainId,
    };
    const sessionStorage = this.getSessionStorage(accountAddress);
    client = (await createSessionSmartAccountClient(config, sessionStorage)) as SessionSmartAccount;
    this.clientCache.set(key, client);
    return client;
  }

  async submitTransaction(params: {
    chainId: number;
    to: string;
    data: string;
    value?: bigint;
    from?: string;
  }): Promise<{ txHash: string }> {
    if (!params.from) {
      console.warn('[Biconomy] submitTransaction: missing from (smart account address), falling back to stub');
      return this.stub.submitTransaction(params);
    }

    try {
      const smartAccount = await this.getOrCreateClient(params.chainId, params.from);
      const tx = {
        to: params.to as `0x${string}`,
        data: (params.data || '0x') as `0x${string}`,
        value: params.value ?? 0n,
      };
      const userOpResponse = await smartAccount.sendTransaction(tx);
      const { transactionHash } = await userOpResponse.waitForTxHash();
      if (!transactionHash) {
        throw new Error('Biconomy waitForTxHash did not return transactionHash');
      }
      return { txHash: transactionHash };
    } catch (err) {
      console.error('[Biconomy] submitTransaction failed', {
        chainId: params.chainId,
        to: params.to,
        from: params.from,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async submitBatch(params: {
    chainId: number;
    from: string;
    transactions: TransactionRequest[];
  }): Promise<{ txHash: string }> {
    if (!params.from || !params.transactions.length) {
      console.warn('[Biconomy] submitBatch: missing from or empty transactions, falling back to stub');
      return this.stub.submitBatch!(params);
    }

    try {
      const smartAccount = await this.getOrCreateClient(params.chainId, params.from);
      const txs = params.transactions.map((t) => ({
        to: t.to as `0x${string}`,
        data: (t.data || '0x') as `0x${string}`,
        value: t.value ?? 0n,
      }));
      const userOpResponse = await smartAccount.sendTransaction(txs);
      const { transactionHash } = await userOpResponse.waitForTxHash();
      if (!transactionHash) {
        throw new Error('Biconomy waitForTxHash did not return transactionHash');
      }
      return { txHash: transactionHash };
    } catch (err) {
      console.error('[Biconomy] submitBatch failed', {
        chainId: params.chainId,
        from: params.from,
        count: params.transactions.length,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
}

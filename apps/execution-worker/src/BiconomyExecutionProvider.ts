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

import path from 'path';
import fs from 'fs';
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

export type GetSessionFromDb = (
  accountAddress: string,
  chainId: number
) => Promise<{ sessionData: unknown; signersData: unknown } | null>;

export function createBiconomyOrStubProvider(options?: { getSessionFromDb?: GetSessionFromDb }): ExecutionProvider {
  if (hasAnyBundlerUrl()) {
    console.log('[Biconomy] Bundler URL(s) present; using Biconomy adapter (real SDK)');
    return new BiconomyExecutionProvider(options);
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
  private getSessionFromDb?: GetSessionFromDb;

  constructor(options?: { getSessionFromDb?: GetSessionFromDb }) {
    this.getSessionFromDb = options?.getSessionFromDb;
  }

  private getSessionStorage(accountAddress: string, chainId: number): SessionFileStorage {
    const hexAddress = accountAddress as `0x${string}`;
    const basePath = sessionStoragePath ?? './sessionStorageData';
    const perChainPath = path.join(path.resolve(basePath), String(chainId));
    // Ensure per-chain directory exists so SessionFileStorage can create its own subfolder inside it.
    if (!fs.existsSync(perChainPath)) {
      fs.mkdirSync(perChainPath, { recursive: true });
    }
    return new SessionFileStorage(hexAddress, perChainPath);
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
    const basePath = sessionStoragePath ?? './sessionStorageData';
    if (this.getSessionFromDb) {
      const fromDb = await this.getSessionFromDb(accountAddress, chainId);
      if (fromDb && (fromDb.sessionData != null || fromDb.signersData != null)) {
        const fs = await import('fs');
        const dir = path.resolve(basePath, String(chainId));
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const prefix = accountAddress.toLowerCase();
        if (fromDb.sessionData != null) {
          fs.writeFileSync(
            path.join(dir, `${prefix}_sessions.json`),
            typeof fromDb.sessionData === 'string' ? fromDb.sessionData : JSON.stringify(fromDb.sessionData),
            'utf8'
          );
        }
        if (fromDb.signersData != null) {
          fs.writeFileSync(
            path.join(dir, `${prefix}_signers.json`),
            typeof fromDb.signersData === 'string' ? fromDb.signersData : JSON.stringify(fromDb.signersData),
            'utf8'
          );
        }
      }
    }
    const config = {
      accountAddress: accountAddress as `0x${string}`,
      bundlerUrl,
      paymasterUrl,
      chainId,
    };
    const sessionStorage = this.getSessionStorage(accountAddress, chainId);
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
      const msg = err instanceof Error ? err.message : String(err);
      if (/Session signer is not provided/i.test(msg)) {
        console.error(
          '[Biconomy] submitTransaction failed: Session signer is not provided. Complete the delegation step in the Mini App and ensure the session is stored where the worker can load it (see README).'
        );
      }
      console.error('[Biconomy] submitTransaction failed', {
        chainId: params.chainId,
        to: params.to,
        from: params.from,
        error: msg,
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
      const msg = err instanceof Error ? err.message : String(err);
      if (/Session signer is not provided/i.test(msg)) {
        console.error(
          '[Biconomy] submitBatch failed: Session signer is not provided. The worker needs a Biconomy session created and stored for this account. In the Mini App, complete the delegation step so a session is created; the session data must be persisted to the backend (same path as BICONOMY_SESSION_STORAGE_PATH) so the worker can load it. See README for details.'
        );
      }
      console.error('[Biconomy] submitBatch failed', {
        chainId: params.chainId,
        from: params.from,
        count: params.transactions.length,
        error: msg,
      });
      throw err;
    }
  }
}

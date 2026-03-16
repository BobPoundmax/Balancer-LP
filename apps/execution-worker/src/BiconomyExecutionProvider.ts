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
const CHAIN_PAYMASTER_ENV: Record<number, string> = {
  42161: 'ARBITRUM_PAYMASTER_URL',
  8453: 'BASE_PAYMASTER_URL',
  10: 'OPTIMISM_PAYMASTER_URL',
  137: 'POLYGON_PAYMASTER_URL',
};

type AAGasMode = 'sponsored' | 'prefund' | 'auto';
const AA_GAS_MODE_VALUES = new Set<AAGasMode>(['sponsored', 'prefund', 'auto']);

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

function getPaymasterUrlForChain(chainId: number): string | undefined {
  const envKey = CHAIN_PAYMASTER_ENV[chainId];
  const perChain = envKey ? process.env[envKey] : undefined;
  return perChain ?? process.env.BICONOMY_PAYMASTER_URL ?? undefined;
}

function getConfiguredPaymasterUrls(): string[] {
  const urls = new Set<string>();
  const fallback = process.env.BICONOMY_PAYMASTER_URL;
  if (fallback) urls.add(fallback);
  for (const envKey of Object.values(CHAIN_PAYMASTER_ENV)) {
    const url = process.env[envKey];
    if (url) urls.add(url);
  }
  return Array.from(urls);
}

function getPaymasterEnvHint(chainId: number): string {
  const envKey = CHAIN_PAYMASTER_ENV[chainId];
  return envKey ? `${envKey} (or BICONOMY_PAYMASTER_URL fallback)` : 'BICONOMY_PAYMASTER_URL';
}

const sessionStoragePath = process.env.BICONOMY_SESSION_STORAGE_PATH;
const aaGasMode = getAAGasMode();

export type GetSessionFromDb = (
  accountAddress: string,
  chainId: number
) => Promise<{ sessionData: unknown; signersData: unknown } | null>;

export class AAGasPrefundRequiredError extends Error {
  readonly code = 'AA_PREFUND_REQUIRED';
  readonly chainId: number;
  readonly smartAccountAddress: string;
  readonly requiredAction = 'Fund smart account with native token or configure paymaster sponsorship';
  readonly rawMessage: string;

  constructor(params: { chainId: number; smartAccountAddress: string; rawMessage: string }) {
    super(
      `AA21 prefund required for smart account ${params.smartAccountAddress} on chain ${params.chainId}. ` +
      'Fund this smart account with native token for gas, or configure a working paymaster.'
    );
    this.name = 'AAGasPrefundRequiredError';
    this.chainId = params.chainId;
    this.smartAccountAddress = params.smartAccountAddress;
    this.rawMessage = params.rawMessage;
  }
}

function getAAGasMode(): AAGasMode {
  const raw = (process.env.AA_GAS_MODE ?? 'auto').trim().toLowerCase();
  if (AA_GAS_MODE_VALUES.has(raw as AAGasMode)) return raw as AAGasMode;
  console.warn(`[Biconomy] Unknown AA_GAS_MODE="${raw}", falling back to "auto"`);
  return 'auto';
}

function normalizeErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function isAa21PrefundError(err: unknown): boolean {
  const msg = normalizeErrorMessage(err);
  return /AA21|didn't pay prefund|SmartAccountInsufficientFundsError/i.test(msg);
}

function validateAAGasConfig(): void {
  const paymasterUrls = getConfiguredPaymasterUrls();
  if (aaGasMode === 'sponsored' && paymasterUrls.length === 0) {
    throw new Error(
      'AA_GAS_MODE is "sponsored" but paymaster URL is not set. ' +
      'Set BICONOMY_PAYMASTER_URL or per-chain ARBITRUM/BASE/OPTIMISM/POLYGON paymaster URL envs.'
    );
  }
  for (const paymasterUrl of paymasterUrls) {
    try {
      const parsed = new URL(paymasterUrl);
      if (!/^https?:$/.test(parsed.protocol)) {
        throw new Error('Paymaster URL must use http/https');
      }
    } catch {
      throw new Error(`Invalid BICONOMY_PAYMASTER_URL: "${paymasterUrl}"`);
    }
  }
  if (aaGasMode === 'prefund') {
    console.log('[Biconomy] AA_GAS_MODE=prefund: smart account native balance is expected for gas');
  } else if (aaGasMode === 'auto' && paymasterUrls.length === 0) {
    console.log('[Biconomy] AA_GAS_MODE=auto and no paymaster URL: using prefund mode for userOps');
  }
}

export function createBiconomyOrStubProvider(options?: { getSessionFromDb?: GetSessionFromDb }): ExecutionProvider {
  if (hasAnyBundlerUrl()) {
    validateAAGasConfig();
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
    const paymasterUrl = getPaymasterUrlForChain(chainId);
    if (aaGasMode === 'sponsored' && !paymasterUrl) {
      throw new Error(
        `AA_GAS_MODE is "sponsored" but paymaster URL is not configured for chain ${chainId}. ` +
        `Set ${getPaymasterEnvHint(chainId)}.`
      );
    }
    const effectiveGasMode = aaGasMode === 'prefund' || !paymasterUrl ? 'prefund' : 'sponsored';
    console.log(
      `[Biconomy] Creating session smart account client chainId=${chainId} account=${accountAddress} mode=${effectiveGasMode} paymaster=${paymasterUrl ? 'configured' : 'none'}`
    );
    const config = {
      accountAddress: accountAddress as `0x${string}`,
      bundlerUrl,
      paymasterUrl: aaGasMode === 'prefund' ? undefined : paymasterUrl,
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
      const msg = normalizeErrorMessage(err);
      if (isAa21PrefundError(err)) {
        throw new AAGasPrefundRequiredError({
          chainId: params.chainId,
          smartAccountAddress: params.from,
          rawMessage: msg,
        });
      }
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
      const msg = normalizeErrorMessage(err);
      if (isAa21PrefundError(err)) {
        throw new AAGasPrefundRequiredError({
          chainId: params.chainId,
          smartAccountAddress: params.from,
          rawMessage: msg,
        });
      }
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

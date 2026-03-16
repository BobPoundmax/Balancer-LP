/**
 * Biconomy session creation for the Mini App.
 * Creates a session key and batch session, then exports sessionData/signersData
 * in the format expected by the API and execution worker (SessionFileStorage).
 */

import type { Chain, Hex } from 'viem';
import { http, createWalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { WalletClient } from 'viem';
import { getConfig } from './api';

/** Session storage format written to {address}_sessions.json */
export type SessionStoreExport = { merkleRoot: string; leafNodes: unknown[] };
/** Signers format written to {address}_signers.json */
export type SignersStoreExport = Record<string, { pbKey: Hex; pvKey: Hex }>;

/**
 * In-memory session storage that implements Biconomy's ISessionStorage and
 * exposes getSessionStoreForExport / getSignerStoreForExport for sending to the API.
 */
export class ExportableSessionStorage {
  readonly smartAccountAddress: Hex;
  private sessionStore: SessionStoreExport = { merkleRoot: '', leafNodes: [] };
  private signerStore: SignersStoreExport = {};

  constructor(smartAccountAddress: Hex) {
    this.smartAccountAddress = smartAccountAddress.toLowerCase() as Hex;
  }

  private toLower(s: string): string {
    return s.toLowerCase();
  }

  private validateSearchParam(param: { sessionID?: string; sessionPublicKey?: Hex; sessionValidationModule?: Hex }): void {
    if (param.sessionID) return;
    if (param.sessionPublicKey && param.sessionValidationModule) return;
    throw new Error('Either pass sessionId or sessionPublicKey + sessionValidationModule');
  }

  async addSessionData(leaf: {
    validUntil: number;
    validAfter: number;
    sessionValidationModule: Hex;
    sessionKeyData: Hex;
    sessionPublicKey: Hex;
    sessionID?: string;
    status: string;
  }): Promise<void> {
    const data = this.sessionStore;
    const leafCopy = { ...leaf };
    (leafCopy as any).sessionValidationModule = this.toLower(leaf.sessionValidationModule);
    (leafCopy as any).sessionPublicKey = this.toLower(leaf.sessionPublicKey);
    data.leafNodes.push(leafCopy);
  }

  async getSessionData(param: { sessionID?: string; sessionPublicKey?: Hex; sessionValidationModule?: Hex; status?: string }): Promise<any> {
    this.validateSearchParam(param);
    const sessions = this.sessionStore.leafNodes as any[];
    const session = sessions.find((s) => {
      if (param.sessionID) return s.sessionID === param.sessionID && (!param.status || s.status === param.status);
      if (param.sessionPublicKey && param.sessionValidationModule)
        return (
          this.toLower(s.sessionPublicKey) === this.toLower(param.sessionPublicKey!) &&
          this.toLower(s.sessionValidationModule) === this.toLower(param.sessionValidationModule!) &&
          (!param.status || s.status === param.status)
        );
      return false;
    });
    if (!session) throw new Error('Session not found.');
    return session;
  }

  async updateSessionStatus(param: { sessionID?: string; sessionPublicKey?: Hex; sessionValidationModule?: Hex }, status: string): Promise<void> {
    this.validateSearchParam(param);
    const data = this.sessionStore;
    const session = (data.leafNodes as any[]).find((s) => {
      if (param.sessionID) return s.sessionID === param.sessionID;
      if (param.sessionPublicKey && param.sessionValidationModule)
        return this.toLower(s.sessionPublicKey) === this.toLower(param.sessionPublicKey!) && this.toLower(s.sessionValidationModule) === this.toLower(param.sessionValidationModule!);
      return false;
    });
    if (!session) throw new Error('Session not found.');
    session.status = status;
  }

  async clearPendingSessions(): Promise<void> {
    this.sessionStore.leafNodes = (this.sessionStore.leafNodes as any[]).filter((s) => s.status !== 'PENDING');
  }

  async revokeSessions(_sessionIDs: string[]): Promise<any[]> {
    return [];
  }

  async addSigner(signerData?: { pbKey: Hex; pvKey: Hex }, chain?: Chain): Promise<any> {
    const { getRandomSigner } = await import('@biconomy/account');
    const { WalletClientSigner } = await import('@biconomy/account');
    const signer = signerData ?? getRandomSigner();
    const accountSigner = privateKeyToAccount(signer.pvKey as `0x${string}`);
    const client = createWalletClient({
      account: accountSigner,
      chain: chain!,
      transport: http(),
    });
    const walletClientSigner = new WalletClientSigner(client, 'json-rpc');
    this.signerStore[this.toLower(accountSigner.address)] = signer;
    return walletClientSigner;
  }

  async getSignerByKey(sessionPublicKey: string, chain: Chain): Promise<any> {
    const signers = this.signerStore;
    const signerData = signers[this.toLower(sessionPublicKey)];
    if (!signerData) throw new Error('Signer not found.');
    const { WalletClientSigner } = await import('@biconomy/account');
    const account = privateKeyToAccount(signerData.pvKey as `0x${string}`);
    const client = createWalletClient({
      account,
      chain,
      transport: http(),
    });
    return new WalletClientSigner(client, 'viem');
  }

  async getSignerBySession(param: { sessionID?: string; sessionPublicKey?: Hex; sessionValidationModule?: Hex }, chain: Chain): Promise<any> {
    const session = await this.getSessionData(param);
    return this.getSignerByKey(session.sessionPublicKey, chain);
  }

  async getAllSessionData(param?: { status?: string }): Promise<any[]> {
    const sessions = this.sessionStore.leafNodes as any[];
    if (!param?.status) return sessions;
    return sessions.filter((s) => s.status === param.status);
  }

  async getMerkleRoot(): Promise<string> {
    return this.sessionStore.merkleRoot;
  }

  async setMerkleRoot(merkleRoot: string): Promise<void> {
    this.sessionStore.merkleRoot = merkleRoot;
  }

  /** Export session store for API / worker (content of _sessions.json). */
  getSessionStoreForExport(): SessionStoreExport {
    return { ...this.sessionStore, leafNodes: [...this.sessionStore.leafNodes] };
  }

  /** Export signers store for API / worker (content of _signers.json). */
  getSignerStoreForExport(): SignersStoreExport {
    return { ...this.signerStore };
  }
}

export type CreateBiconomySessionParams = {
  chainId: number;
  /** Viem chain object for the chainId */
  chain: Chain;
  /** Wallet client (user's EOA) for signing the session tx */
  walletClient: WalletClient;
  /** NPM address for the chain */
  npmAddress: string;
  /** Token0 and token1 for approve policies */
  token0Address: string;
  token1Address: string;
  /** SwapRouter address for rebalance swap; if provided, session will allow approve(token0/1 → router) and exactInputSingle. */
  swapRouterAddress?: string | null;
};

export type CreateBiconomySessionResult = {
  sessionData: SessionStoreExport;
  signersData: SignersStoreExport;
  smartAccountAddress: string;
};

/**
 * Create a Biconomy session for the given chain and export sessionData/signersData.
 * Uses createSmartAccountClient, createSessionKeyEOA, createBatchSession with policies
 * for NPM (mint, increaseLiquidity, decreaseLiquidity, collect) and ERC20 approve.
 */
export async function createBiconomySession(params: CreateBiconomySessionParams): Promise<CreateBiconomySessionResult> {
  const { chainId, chain, walletClient, npmAddress, token0Address, token1Address, swapRouterAddress } = params;

  const config = await getConfig(chainId);
  const bundlerUrl = config.bundlerUrlByChainId?.[String(chainId)];
  if (!bundlerUrl) {
    throw new Error(`No Biconomy bundler URL for chain ${chainId}. Configure BUNDLER_URL or per-chain URL in the API .env.`);
  }

  const {
    createSmartAccountClient,
    createSessionKeyEOA,
    createBatchSession,
    createABISessionDatum,
  } = await import('@biconomy/account');

  const smartAccount = await createSmartAccountClient({
    signer: walletClient,
    bundlerUrl,
    chainId,
  });

  const smartAccountAddress = (await smartAccount.getAccountAddress()) as string;
  const exportableStorage = new ExportableSessionStorage(smartAccountAddress as Hex);

  const { sessionKeyAddress } = await createSessionKeyEOA(smartAccount, chain, exportableStorage);

  const npmAddressHex = npmAddress as Hex;
  const interval = { validUntil: 0, validAfter: 0 };
  const valueLimit = BigInt(0);

  const leaves: Parameters<typeof createBatchSession>[2] = [
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: token0Address as Hex,
      functionSelector: 'approve(address,uint256)',
      rules: [{ offset: 0, condition: 0, referenceValue: npmAddressHex }],
      valueLimit,
    }),
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: token1Address as Hex,
      functionSelector: 'approve(address,uint256)',
      rules: [{ offset: 0, condition: 0, referenceValue: npmAddressHex }],
      valueLimit,
    }),
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: npmAddress as Hex,
      functionSelector: 'mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))',
      rules: [],
      valueLimit,
    }),
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: npmAddress as Hex,
      functionSelector: 'increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256))',
      rules: [],
      valueLimit,
    }),
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: npmAddress as Hex,
      functionSelector: 'decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))',
      rules: [],
      valueLimit,
    }),
    createABISessionDatum({
      interval,
      sessionKeyAddress: sessionKeyAddress as Hex,
      contractAddress: npmAddress as Hex,
      functionSelector: 'collect((uint256,address,uint128,uint128))',
      rules: [],
      valueLimit,
    }),
  ];

  if (swapRouterAddress) {
    const routerHex = swapRouterAddress as Hex;
    leaves.push(
      createABISessionDatum({
        interval,
        sessionKeyAddress: sessionKeyAddress as Hex,
        contractAddress: token0Address as Hex,
        functionSelector: 'approve(address,uint256)',
        rules: [{ offset: 0, condition: 0, referenceValue: routerHex }],
        valueLimit,
      }),
      createABISessionDatum({
        interval,
        sessionKeyAddress: sessionKeyAddress as Hex,
        contractAddress: token1Address as Hex,
        functionSelector: 'approve(address,uint256)',
        rules: [{ offset: 0, condition: 0, referenceValue: routerHex }],
        valueLimit,
      }),
      createABISessionDatum({
        interval,
        sessionKeyAddress: sessionKeyAddress as Hex,
        contractAddress: routerHex,
        functionSelector: 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))',
        rules: [],
        valueLimit,
      })
    );
  }

  const { wait } = await createBatchSession(smartAccount, exportableStorage as any, leaves, undefined);

  const { success } = await wait();
  if (!success) {
    throw new Error('Biconomy session transaction failed');
  }

  return {
    sessionData: exportableStorage.getSessionStoreForExport(),
    signersData: exportableStorage.getSignerStoreForExport(),
    smartAccountAddress,
  };
}

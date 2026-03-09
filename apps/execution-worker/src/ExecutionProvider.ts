export interface TransactionRequest {
  to: string;
  data: string;
  value?: bigint;
}

/**
 * Abstraction for signing and submitting transactions (relayer or smart wallet).
 * MVP: stub; then Biconomy adapter.
 * submitBatch: optional; used for batched approve + mint in one userOp (Biconomy).
 */
export interface ExecutionProvider {
  submitTransaction(params: {
    chainId: number;
    to: string;
    data: string;
    value?: bigint;
    from?: string;
  }): Promise<{ txHash: string }>;

  /** Submit multiple calls in one userOp (e.g. approve token0, approve token1, mint). Returns single txHash for the batch. */
  submitBatch?(params: {
    chainId: number;
    from: string;
    transactions: TransactionRequest[];
  }): Promise<{ txHash: string }>;
}

/**
 * Stub provider: logs and returns a fake tx hash. Used until Biconomy is wired.
 */
export class StubExecutionProvider implements ExecutionProvider {
  async submitTransaction(params: {
    chainId: number;
    to: string;
    data: string;
    value?: bigint;
    from?: string;
  }): Promise<{ txHash: string }> {
    console.log('[StubExecutionProvider] submitTransaction', {
      chainId: params.chainId,
      to: params.to,
      dataLength: params.data?.length ?? 0,
      from: params.from,
    });
    return { txHash: '0x' + '0'.repeat(64) };
  }

  async submitBatch(params: {
    chainId: number;
    from: string;
    transactions: TransactionRequest[];
  }): Promise<{ txHash: string }> {
    console.log('[StubExecutionProvider] submitBatch', {
      chainId: params.chainId,
      from: params.from,
      count: params.transactions.length,
    });
    return { txHash: '0x' + '0'.repeat(64) };
  }
}

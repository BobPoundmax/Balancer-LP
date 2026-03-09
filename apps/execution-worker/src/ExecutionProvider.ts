/**
 * Abstraction for signing and submitting transactions (relayer or smart wallet).
 * MVP: stub; then Biconomy adapter.
 */
export interface ExecutionProvider {
  submitTransaction(params: {
    chainId: number;
    to: string;
    data: string;
    value?: bigint;
    from?: string;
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
}

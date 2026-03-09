/**
 * Biconomy adapter for ExecutionProvider.
 * User signs in-app once (session key / module); backend uses this provider to submit txs.
 *
 * To enable: set BICONOMY_BUNDLER_URL, BICONOMY_SESSION_PRIVATE_KEY (and optionally
 * BICONOMY_PAYMASTER_API_KEY). Install: npm i @biconomy/account viem
 * Then implement sendTransaction via createSmartAccountClient (see Biconomy docs).
 *
 * Until then, uses StubExecutionProvider so the worker runs and jobs are processed (stub only).
 */

import type { ExecutionProvider } from './ExecutionProvider.js';
import { StubExecutionProvider } from './ExecutionProvider.js';

const bundlerUrl = process.env.BICONOMY_BUNDLER_URL;
const sessionPrivateKey = process.env.BICONOMY_SESSION_PRIVATE_KEY;

export function createBiconomyOrStubProvider(): ExecutionProvider {
  if (bundlerUrl && sessionPrivateKey) {
    console.log('[Biconomy] Config present; using Biconomy adapter (placeholder — implement with @biconomy/account)');
    return new BiconomyExecutionProvider();
  }
  return new StubExecutionProvider();
}

class BiconomyExecutionProvider implements ExecutionProvider {
  private stub = new StubExecutionProvider();

  async submitTransaction(params: {
    chainId: number;
    to: string;
    data: string;
    value?: bigint;
    from?: string;
  }): Promise<{ txHash: string }> {
    console.log('[Biconomy] submitTransaction (placeholder)', {
      chainId: params.chainId,
      to: params.to,
      from: params.from,
    });
    return this.stub.submitTransaction(params);
  }
}

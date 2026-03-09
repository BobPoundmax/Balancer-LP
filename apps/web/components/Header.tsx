'use client';

import { useAccount, useDisconnect } from 'wagmi';

/**
 * Header shown when wallet is connected: wallet address (shortened) and Disconnect button in top right.
 */
export function Header() {
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();

  if (!isConnected || !address) return null;

  const shortAddress = `${address.slice(0, 6)}...${address.slice(-4)}`;

  return (
    <header className="appHeader">
      <div className="appHeaderWallet">
        <span className="appHeaderAddress">{shortAddress}</span>
        <button
          type="button"
          onClick={() => disconnect()}
          className="btn btnSecondary btnHeader"
        >
          Disconnect
        </button>
      </div>
    </header>
  );
}

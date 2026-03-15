'use client';

import { useState, useEffect } from 'react';
import { useAccount, useDisconnect } from 'wagmi';
import { useTranslations } from 'next-intl';
import { LanguageSelector } from './LanguageSelector';

/**
 * Header shown when wallet is connected: wallet address (shortened), language selector, and Disconnect button in top right.
 * Wallet-dependent UI is rendered only after mount to avoid server/client hydration mismatch (wagmi has no address on server).
 */
export function Header() {
  const [hasMounted, setHasMounted] = useState(false);
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const t = useTranslations('actions');

  useEffect(() => {
    setHasMounted(true);
  }, []);

  return (
    <header className="appHeader">
      <div className="appHeaderWallet">
        <LanguageSelector />
        {hasMounted && isConnected && address && (
          <>
            <span className="appHeaderAddress">{`${address.slice(0, 6)}...${address.slice(-4)}`}</span>
            <button
              type="button"
              onClick={() => disconnect()}
              className="btn btnSecondary btnHeader"
            >
              {t('disconnect')}
            </button>
          </>
        )}
      </div>
    </header>
  );
}

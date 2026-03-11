'use client';

import { useAccount, useDisconnect } from 'wagmi';
import { useTranslations } from 'next-intl';
import { LanguageSelector } from './LanguageSelector';

/**
 * Header shown when wallet is connected: wallet address (shortened), language selector, and Disconnect button in top right.
 */
export function Header() {
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const t = useTranslations('actions');

  if (!isConnected || !address) {
    return (
      <header className="appHeader">
        <div className="appHeaderWallet">
          <LanguageSelector />
        </div>
      </header>
    );
  }

  const shortAddress = `${address.slice(0, 6)}...${address.slice(-4)}`;

  return (
    <header className="appHeader">
      <div className="appHeaderWallet">
        <LanguageSelector />
        <span className="appHeaderAddress">{shortAddress}</span>
        <button
          type="button"
          onClick={() => disconnect()}
          className="btn btnSecondary btnHeader"
        >
          {t('disconnect')}
        </button>
      </div>
    </header>
  );
}

'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider, createConfig, http } from 'wagmi';
import { mainnet, arbitrum, base, optimism, polygon } from 'wagmi/chains';
import { injected, metaMask, walletConnect } from 'wagmi/connectors';
import type { ReactNode } from 'react';

const config = createConfig({
  chains: [arbitrum, base, optimism, polygon, mainnet],
  connectors: [
    walletConnect({
      projectId: process.env.NEXT_PUBLIC_WC_PROJECT_ID ?? '',
      metadata: {
        name: 'Balancer LP Bot',
        description: 'Telegram Mini App for Uniswap v3 concentrated liquidity',
        url: 'https://example.com',
        icons: ['https://avatars.githubusercontent.com/u/103190390?s=200&v=4'],
      },
      showQrModal: true,
    }),
    metaMask(),
    injected(),
  ],
  transports: {
    [arbitrum.id]: http(),
    [base.id]: http(),
    [optimism.id]: http(),
    [polygon.id]: http(),
    [mainnet.id]: http(),
  },
});

const queryClient = new QueryClient();

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}

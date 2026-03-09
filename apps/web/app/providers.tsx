'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider, createConfig, http } from 'wagmi';
import { mainnet, arbitrum, base, optimism, polygon } from 'wagmi/chains';
import { injected, metaMask } from 'wagmi/connectors';
import type { ReactNode } from 'react';

const config = createConfig({
  chains: [arbitrum, base, optimism, polygon, mainnet],
  connectors: [metaMask(), injected()],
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

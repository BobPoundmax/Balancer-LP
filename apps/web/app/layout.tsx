import { Inter } from 'next/font/google';
import './globals.css';
import { Providers } from './providers';
import { TelegramInit } from '../components/TelegramInit';
import { Header } from '../components/Header';

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600', '700'] });

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.className}>
      <body>
        <Providers>
          <TelegramInit />
          <Header />
          {children}
        </Providers>
      </body>
    </html>
  );
}

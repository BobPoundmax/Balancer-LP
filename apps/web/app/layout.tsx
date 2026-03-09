import { Providers } from './providers';
import { TelegramInit } from '../components/TelegramInit';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <TelegramInit />
          {children}
        </Providers>
      </body>
    </html>
  );
}

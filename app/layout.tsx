import type { Metadata, Viewport } from 'next';
import { pixel, text } from '@/lib/fonts';
import './globals.css';

export const metadata: Metadata = { title: 'Agent Hub', description: 'Agent Valley — talk to and watch your agents.' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, userScalable: false };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${pixel.variable} ${text.variable}`}>{children}</body>
    </html>
  );
}

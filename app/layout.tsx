import type {Metadata} from 'next';
import {Archivo, IBM_Plex_Mono} from 'next/font/google';
import {Analytics} from '@vercel/analytics/next';
import './globals.css';

// Archivo's width axis gives the expanded caps used for headings and labels.
const sans = Archivo({subsets: ['latin'], axes: ['wdth'], variable: '--font-sans'});
const mono = IBM_Plex_Mono({subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono'});

export const metadata: Metadata = {
  title: 'Audio Stickers',
  description: 'Cut a WhatsApp sound sticker from a YouTube video or Instagram Reel.'
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Vantora – Member area',
  description: 'Crypto trading course member area',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/apple-touch-icon.png',
  },
  robots: { index: false, follow: false },
};

// Without this, mobile browsers render the page at a desktop-width virtual
// viewport (~980px) and scale it down, so the stylesheet's existing
// max-width:600px/860px/900px/980px media queries never actually match a
// real phone's reported width - the responsive CSS is already there, it
// just never activates. This is the one thing that turns it on.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

// App pages reuse the public site's stylesheet so everything looks the same.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap"
        />
        <link rel="stylesheet" href="/assets/css/style.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}

import type { Metadata, Viewport } from "next";
import "@smart-gate/tokens/tokens.css";
import "./globals.css";
import "./qr-terminal.css";
import ErrorBoundary from "@/components/ErrorBoundary";
import { ConsoleFilterClient } from "@/components/ConsoleFilterClient";

// 🔴 FIX BUG #1: Wrap the kiosk in an ErrorBoundary to prevent white screen crashes

export const metadata: Metadata = {
  title: "Smart Gate — Access Control",
  description:
    "Access terminal for the Smart Gate — read the school ID or the face, show the record, keep the log",
  manifest: "/manifest.json",
  icons: {
    icon: [{ url: "/icon-192.svg", type: "image/svg+xml" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Gate Kiosk",
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#1d4ed8",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link
          href="https://fonts.googleapis.com/css2?family=Urbanist:wght@400;500;600;700;800&family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600;8..60,700&display=swap"
          rel="stylesheet"
        />
        <link rel="apple-touch-icon" href="/icon-192.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
      </head>
      <body className="font-sans antialiased">
        <ErrorBoundary>
          <ConsoleFilterClient />
          {children}
        </ErrorBoundary>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(
                    function(registration) {
                      console.log('SW registered:', registration.scope);
                      // The tablet is often left on for days, so ask for a new
                      // worker on every boot instead of waiting for a reload:
                      // a long-lived worker pins the old model cache.
                      registration.update().catch(function() {});
                    },
                    function(err) {
                      console.log('SW registration failed:', err);
                    }
                  );
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}

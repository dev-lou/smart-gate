import type { Metadata, Viewport } from "next";
import "@smart-gate/tokens/tokens.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Smart Gate — Admin Dashboard",
  description: "Manage students, view logs, and configure system settings",
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ??
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000"),
  ),
  icons: {
    icon: [{ url: "/logo-icon.svg", type: "image/svg+xml" }],
  },
  openGraph: {
    title: "Smart Gate — Admin Dashboard",
    description: "Manage students, view logs, and configure system settings",
    images: [{ url: "/isufst-logo-transparent.png", width: 601, height: 418, alt: "ISUFST" }],
  },
};

export const viewport: Viewport = {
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
      </head>
      <body className="font-sans antialiased text-surface-900 min-h-screen">{children}</body>
    </html>
  );
}

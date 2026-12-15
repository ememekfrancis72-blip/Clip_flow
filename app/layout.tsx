import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/toast";
import { LanguageSwitcher } from "@/components/language-switcher";
import { WeglotProvider } from "@weglot/translate-react/react/next";
import { Inter } from "next/font/google";
import { APP_NAME } from "@/lib/config";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const metadata: Metadata = {
  title: {
    default: `${APP_NAME} — Turn long videos into moments worth sharing`,
    template: `%s · ${APP_NAME}`,
  },
  description:
    "ClipFlow analyses long videos, finds the moments worth watching, and renders captioned vertical clips ready for every platform.",
  applicationName: APP_NAME,
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: APP_NAME,
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#090811",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("clipflow-theme");document.documentElement.dataset.theme=t==="light"?"light":"dark";}catch(e){document.documentElement.dataset.theme="dark";}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning className={inter.variable}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased font-sans" style={{ fontFamily: "var(--font-inter), var(--font-sans)" }}>
        <WeglotProvider>
          <LanguageSwitcher />
          <ToastProvider>{children}</ToastProvider>
        </WeglotProvider>
      </body>
    </html>
  );
}

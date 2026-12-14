import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/toast";
import { LanguageSwitcher } from "@/components/language-switcher";
import { WeglotProvider } from "@weglot/translate-react/react/next";
import { Inter } from "next/font/google";
import { APP_NAME } from "@/lib/config";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const metadata: Metadata = {
  title: `${APP_NAME} — Turn long videos into moments worth sharing`,
  description:
    "ClipFlow analyses long videos, finds the moments worth watching, and renders captioned vertical clips ready for every platform.",
};

export const viewport: Viewport = {
  themeColor: "#0a0a0b",
  width: "device-width",
  initialScale: 1,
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

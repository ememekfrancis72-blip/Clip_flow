import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/toast";
import { LanguageSwitcher } from "@/components/language-switcher";
import { WeglotProvider } from "@weglot/translate-react/react/next";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = {
  title: `${APP_NAME} — Turn long videos into scroll-stopping shorts`,
  description:
    "ClipFlow analyses long videos, finds the moments worth watching, and renders captioned vertical clips ready for every platform.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("clipflow-theme");document.documentElement.dataset.theme=t==="dark"?"dark":"light";}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <WeglotProvider>
          <LanguageSwitcher />
          <ToastProvider>{children}</ToastProvider>
        </WeglotProvider>
      </body>
    </html>
  );
}

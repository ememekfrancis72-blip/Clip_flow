import type { NextConfig } from "next";
import { withWeglot } from "@weglot/translate-react/next";

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

const allowedDevOrigins = process.env.ALLOWED_DEV_ORIGINS
  ? process.env.ALLOWED_DEV_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;

const nextConfig: NextConfig = {
  allowedDevOrigins,
  serverExternalPackages: ["archiver"],
  poweredByHeader: false,
  compress: true,
  experimental: {
    proxyTimeout: 120_000,
    // Tree-shake the icon barrel so pages only ship the icons they use.
    optimizePackageImports: ["lucide-react"],
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default async function config(): Promise<NextConfig> {
  if (!process.env.WEGLOT_API_KEY) return nextConfig;
  return await withWeglot(nextConfig, { sourceRoot: "." });
}

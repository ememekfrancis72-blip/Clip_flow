import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["archiver"],
  experimental: {
    proxyTimeout: 120_000,
  },
};

export default nextConfig;

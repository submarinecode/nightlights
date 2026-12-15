import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["h5wasm", "@vercel/blob"],
  outputFileTracingIncludes: {
    "/api/cron/prk": [
      "./scripts/cron-prk.mjs",
      "./data/prk/zones.bin.gz",
      "./public/prk/index.json",
      "./node_modules/h5wasm/package.json",
      "./node_modules/h5wasm/dist/node/**",
    ],
  },
};

export default nextConfig;

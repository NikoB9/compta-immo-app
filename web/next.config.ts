import type { NextConfig } from "next";
import { resolve } from "node:path";

const repositoryRoot = resolve(__dirname, "..");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingRoot: repositoryRoot,
  turbopack: { root: repositoryRoot },
  experimental: {
    // Because src/proxy.ts reads every request, Next keeps only the start of a body over this size and
    // reports no error. Keep it above the largest upload plus its form: 25 MiB in private-store.ts.
    proxyClientMaxBodySize: 27 * 1024 * 1024,
  },
};

export default nextConfig;

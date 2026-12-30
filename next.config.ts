import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_PHASE3_BUILD_DIR || ".next",
};

export default nextConfig;

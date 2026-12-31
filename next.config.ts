import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_PHASE5_BUILD_DIR || process.env.NEXT_PHASE4_BUILD_DIR || process.env.NEXT_PHASE3_BUILD_DIR || ".next",
};

export default nextConfig;

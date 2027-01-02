import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_PHASE5_BUILD_DIR || process.env.NEXT_PHASE4_BUILD_DIR || process.env.NEXT_PHASE3_BUILD_DIR || ".next",
  serverExternalPackages: ["pdfkit", "pdfjs-dist", "mammoth", "nodemailer"],
  outputFileTracingIncludes: {
    "/api/organizations/[orgId]/proposals/[proposalId]/files": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", "./node_modules/pdfjs-dist/standard_fonts/**"],
    "/api/organizations/[orgId]/proposals/[proposalId]/files/[fileId]/retry": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", "./node_modules/pdfjs-dist/standard_fonts/**"],
  },
};

export default nextConfig;

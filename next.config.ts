import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [{ source: "/update/latest.json", headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] }];
  },
  outputFileTracingExcludes: {
    "/*": ["./data/**/*"],
  },
};

export default nextConfig;

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: false,
  // Chrome opens the app at http://127.0.0.1:4317. Next's dev guard only
  // allows localhost by default, so the HMR socket is rejected and the
  // client never hydrates.
  allowedDevOrigins: ["127.0.0.1"],
  serverExternalPackages: ["exiftool-vendored", "sharp", "archiver"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

import type { NextConfig } from "next";

const apiUrl = process.env.API_URL ?? "http://127.0.0.1:5000";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // Dashboards are client-rendered with TanStack Query; storefront pages use classic
  // server rendering. Cache Components can be adopted later route by route.
  cacheComponents: false,
  transpilePackages: ["@ebook/shared"],
  experimental: {
    // proxy.ts never matches /api, but if it ever did, large PDF uploads must not be truncated
    // at the 10MB default. Keep in line with the API's MAX_PDF_MB.
    proxyClientMaxBodySize: "210mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // The browser only ever talks to this origin. /api/* is proxied to the Express API so
  // the session cookie stays first-party and no CORS is needed.
  async rewrites() {
    return {
      beforeFiles: [
        // Public book covers come from the website's own cache (app/covers), not the API, so they
        // stay visible while the API is down. Links without a version still go to the API.
        {
          source: "/api/v1/products/:slug/cover",
          has: [{ type: "query", key: "v", value: "(?<version>[a-f0-9]{24})" }],
          destination: "/covers/:slug/:version",
        },
      ],
      afterFiles: [
        { source: "/api/:path*", destination: `${apiUrl}/api/:path*` },
        // Affiliate referral links: the API records the click, sets the referral cookie and redirects.
        { source: "/r/:code", destination: `${apiUrl}/api/v1/r/:code` },
      ],
      fallback: [],
    };
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Always revalidate the service worker so updates reach installed apps quickly.
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;

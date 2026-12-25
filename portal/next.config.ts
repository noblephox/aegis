import { existsSync } from "node:fs"

import type { NextConfig } from "next"

// Strict headers for a panel behind a TLS proxy. The pages' Content-Security-Policy
// is not here: it carries a per-request nonce, so proxy.ts sets it (lib/csp.ts).
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
]

const nextConfig: NextConfig = {
  // A served copy can build into its own directory (NEXT_DIST_DIR=.next-serve),
  // so a later `next build` (e.g. the nextjs-guard hook) can't pull files out
  // from under the running server.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // The Docker image runs .next/standalone/server.js (deploy/Dockerfile).
  output: "standalone",
  // The kit's showcase only (a panel has no components/docs): its pages read
  // source files to print examples and tokens. With the nonce CSP every page
  // renders per request, so the standalone server needs those files too.
  ...(existsSync("components/docs")
    ? {
        outputFileTracingIncludes: {
          "/**": [
            "./components/**/*",
            "./hooks/**/*",
            "./lib/**/*",
            "./app/**/*",
            "./kit.config.ts",
          ],
        },
      }
    : {}),
  reactStrictMode: true,
  // Tells the shell that a page is being opened, however it is opened (PageOpening).
  instrumentationClientInject: ["./lib/page-opening.ts"],
  // A panel whose proxy.ts matches /api makes Next buffer each /api body and quietly end
  // it at this size. Above the /api route's own 10 MiB cap (MAX_BODY_BYTES), the route
  // always sees past its limit and answers 413, never forwarding a truncated body.
  experimental: {
    proxyClientMaxBodySize: "11mb",
    optimizePackageImports: [
      "recharts",
      "@base-ui/react",
      "@tanstack/react-table",
      "lucide-react",
    ],
  },
  // Next's dev indicator sits in a corner, and every corner of the shell holds
  // a control (the tile, the theme toggle, the operator, Save). Off; compile and
  // runtime errors still show.
  devIndicators: false,
  // Keep AGENTS.md in sync with CLAUDE.md and GEMINI.md without Next.js
  // appending its own boilerplate block on `next dev`.
  agentRules: false,
  poweredByHeader: false,
  async headers() {
    return [
      // Icons are fetched by the browser itself, outside the page; a
      // Cross-Origin-Resource-Policy on them can make it drop the icon.
      {
        source: "/((?!icon|apple-icon).*)",
        headers: securityHeaders,
      },
      // The /api proxy's JSON and /docs-index.json skip proxy.ts (no nonce to carry):
      // a fixed policy that lets them run nothing and frame nothing.
      {
        source: "/api/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; frame-ancestors 'none'",
          },
        ],
      },
      {
        source: "/docs-index.json",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; frame-ancestors 'none'",
          },
        ],
      },
      {
        source: "/:path(icon.*|apple-icon.*)",
        headers: securityHeaders.filter(
          ({ key }) => key !== "Cross-Origin-Resource-Policy"
        ),
      },
    ]
  },
}

export default nextConfig

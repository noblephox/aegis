import { NextResponse, type NextRequest } from "next/server"

import { withCsp } from "@/lib/csp"
import { fromProxy } from "@/lib/proxy-trust"

// The panel's proxy (Next 16's middleware). Enforces PROXY_SECRET on all
// rendered pages (fail-closed in production) and attaches per-request CSP nonces.
export function proxy(request: NextRequest) {
  if (!fromProxy(request.headers)) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: { "cache-control": "no-store" },
    })
  }
  return withCsp(request)
}

export const config = {
  // Every rendered page; exclude static assets, /api (enforces its own proxy + CSRF check),
  // and /healthz (container liveness probe).
  matcher:
    "/((?!_next/static|_next/image|icon|apple-icon|docs-index\\.json|api/|healthz$).*)",
}

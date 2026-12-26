import { createHash } from "crypto";

/**
 * The container's health check (compose `healthcheck`, a deploy agent's
 * health URL): 2xx when the panel serves.
 * It deliberately doesn't call the backend: a backend outage should show up
 * in the panel as an error state, not roll back a working frontend.
 *
 * The daemon asks here too before it lets the portal take over: the header
 * says that this is the SSO portal, and that it has the right secret.
 */
export const dynamic = "force-dynamic";

export function GET() {
  const mark = createHash("sha256")
    .update(`aegis-portal:${process.env.PROXY_SECRET}`)
    .digest("hex");
  return new Response("ok\n", {
    headers: { "Cache-Control": "no-store", "X-Aegis-Portal": mark },
  });
}

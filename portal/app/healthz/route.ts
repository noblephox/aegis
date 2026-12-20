/**
 * The container's health check (compose `healthcheck`, a deploy agent's
 * health URL): 2xx when the panel serves.
 * It deliberately doesn't call the backend: a backend outage should show up
 * in the panel as an error state, not roll back a working frontend.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok\n", { headers: { "Cache-Control": "no-store" } });
}

import { fromProxy } from "@/lib/proxy-trust";

/** The origin that the visitor's browser sees, or null when it is unclear. */
export function publicOriginFrom(incoming: Headers): string | null {
  const trusted = fromProxy(incoming);
  const forwardedHost = trusted
    ? (incoming.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "")
    : "";
  const host =
    forwardedHost || (incoming.get("host")?.split(",")[0]?.trim() ?? "");
  if (!host || /[\s/\\@?]/.test(host)) return null;

  const lowerHost = host.toLowerCase();
  const rawProto = trusted ? (incoming.get("x-forwarded-proto") ?? "") : "";
  const firstProto = rawProto.split(",")[0]?.trim().toLowerCase();
  let proto: "http" | "https";
  if (firstProto) {
    if (firstProto !== "http" && firstProto !== "https") return null;
    proto = firstProto;
  } else if (
    lowerHost === "localhost" ||
    lowerHost.startsWith("localhost:") ||
    lowerHost === "127.0.0.1" ||
    lowerHost.startsWith("127.0.0.1:") ||
    lowerHost === "[::1]" ||
    lowerHost.startsWith("[::1]:")
  ) {
    proto = "http";
  } else {
    proto = "https";
  }

  try {
    const parsed = new URL(`${proto}://${host}`);
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    const expectedHost = lowerHost.replace(
      proto === "https" ? /:443$/ : /:80$/,
      "",
    );
    if (parsed.host.toLowerCase() !== expectedHost) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * An address on the portal itself as a path, so that nobody is told that they
 * continue to the portal. That is `/_auth/handoff`, on the way to a site on
 * another domain.
 */
export function ownPath(next: string, origin?: string | null): string {
  return origin && next.startsWith(`${origin}/`)
    ? next.slice(origin.length)
    : next;
}

import type { AddressFamily } from "@/lib/aegis-api";

const PART = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${PART}(?:\\.${PART}){3}$`);

function isIPv6(text: string): boolean {
  if (!text.includes(":") || !/^[0-9a-f:.]+$/i.test(text)) return false;
  try {
    new URL(`http://[${text}]/`);
    return true;
  } catch {
    return false;
  }
}

/** What is wrong with a typed address; the daemon has the last word. */
export function addressProblem(
  family: AddressFamily,
  typed: string,
): string | null {
  if (family === "ipv4")
    return IPV4.test(typed) ? null : "Enter an address like 203.0.113.10";
  return isIPv6(typed) ? null : "Enter an address like 2001:db8::10";
}

/** "A", "AAAA" or both, for the addresses that names lead to. */
export const recordTypes = (ips: readonly string[]): string =>
  [...new Set(ips.map((ip) => (ip.includes(":") ? "AAAA" : "A")))].join(
    " and ",
  ) || "A";

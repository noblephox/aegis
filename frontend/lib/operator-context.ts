import "server-only";

import type { StatusResponse } from "@/lib/aegis-api";
import { serverAegisApi } from "@/lib/aegis-server-api";
import {
  parseAuthMethod,
  parseGroupList,
  type OperatorContext,
} from "@/lib/lockout";
import { getAuthMethod } from "@/lib/operator";

/**
 * Who is using the panel, for the self-lockout checks (`lib/lockout.ts`).
 * `null` when nobody is signed in (a public panel) or the operator has no
 * user record: there is then no one these checks could lock out.
 * Pass `status` when the page already fetched it.
 */
export async function getOperatorContext(
  status?: StatusResponse,
): Promise<OperatorContext | null> {
  const [st, method] = await Promise.all([
    status ?? serverAegisApi.status(),
    getAuthMethod(),
  ]);
  const username = (st.actor ?? "").trim();
  if (!username || username === "anonymous" || username === "unknown") {
    return null;
  }
  const user = await serverAegisApi
    .userGet(username)
    .then((res) => res.user)
    .catch(() => null);
  if (!user) return null;
  return {
    username: user.username,
    groups: user.groups,
    method: parseAuthMethod(method),
    panelDomain: st.panel_domain ?? "",
    panelGroups: parseGroupList(st.panel_group),
  };
}

"use client";

import { useEffect } from "react";

import { toast } from "@/components/ui/toast";
import { onCaddyWaiting } from "@/lib/aegis-api";

/** Says quietly that a saved change is not in effect yet. Mounted once. */
export function CaddyWaiting() {
  useEffect(
    () =>
      onCaddyWaiting(() => {
        toast.add({
          title: "Saved, but not in effect yet",
          description:
            "Caddy cannot be reached. It gets the change as soon as it is back.",
        });
      }),
    [],
  );
  return null;
}

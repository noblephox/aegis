import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

const here = new Set<() => void>();

/** Opens the "new" dialog of the page that is shown; false when it has none. */
export function openNewHere(): boolean {
  for (const open of here) open();
  return here.size > 0;
}

/** Opens the page's "new" dialog for an address that ends in ?new=1. */
export function useOpenNew(open: () => void) {
  const wanted = useSearchParams().get("new") === "1";
  const router = useRouter();
  const path = usePathname();
  const pending = useRef(false);
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const run = () => latest.current();
    here.add(run);
    return () => {
      here.delete(run);
    };
  }, []);
  useEffect(() => {
    if (wanted) {
      // First the plain address: the dialog itself adds a step to the history.
      pending.current = true;
      router.replace(path, { scroll: false });
    } else if (pending.current) {
      pending.current = false;
      latest.current();
    }
  }, [wanted, router, path]);
}

"use client";

import { useState } from "react";

import { Pager } from "@/components/kit/pager";

/** One page of a list inside a card, and its pager once there is a second. */
export function usePaged<T>(items: readonly T[], size: number, label: string) {
  const [asked, setAsked] = useState(1);
  const pages = Math.max(1, Math.ceil(items.length / size));
  // The list can get shorter while a later page is open.
  const page = Math.min(asked, pages);
  const offset = (page - 1) * size;
  const shown = items.slice(offset, offset + size);
  return {
    shown,
    first: () => setAsked(1),
    pager:
      pages > 1 ? (
        <Pager
          className="mt-3"
          label={label}
          total={items.length}
          offset={offset}
          count={shown.length}
          page={page}
          pageSize={size}
          hasPrev={page > 1}
          hasNext={page < pages}
          onPrev={() => setAsked(page - 1)}
          onNext={() => setAsked(page + 1)}
          onPageChange={setAsked}
        />
      ) : null,
  };
}

import { useConvex } from "convex/react";
import { useCallback } from "react";
import { api } from "@/convex/_generated/api";
import type { FranchiseLink } from "@/lib/recommendations/franchise";

/** A page of picks does not wait longer than this for them. */
const WAIT_MS = 2500;

/**
 * Reads the revivals, spin-offs and films that go with the viewer's titles,
 * for a page being built. They are an addition: offline, or on a backend that
 * does not know them, there are simply none. Asked rather than subscribed to,
 * because a subscription that fails takes the whole screen down.
 */
export function useFranchiseLinks() {
  const convex = useConvex();
  return useCallback(async (): Promise<FranchiseLink[]> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        convex.query(api.franchises.getRelatedForViewer, {}),
        new Promise<FranchiseLink[]>((resolve) => {
          timer = setTimeout(() => resolve([]), WAIT_MS);
        }),
      ]);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }, [convex]);
}

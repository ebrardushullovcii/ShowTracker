import { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from "react";
import { withRecentSearch } from "@/lib/recent-searches";

function useHistory(reset: boolean) {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    if (reset) setRecent([]);
  }, [reset]);

  return useMemo(() => ({
    recent,
    remember: (query: string) => setRecent((terms) => withRecentSearch(terms, query)),
    remove: (query: string) => setRecent((terms) => terms.filter((term) => term !== query)),
    clear: () => setRecent([]),
  }), [recent]);
}

const RecentSearches = createContext<ReturnType<typeof useHistory> | null>(null);

// Search is a pushed screen on iOS. Keep the history across dismissals,
// but never write it to storage or carry it across sign-outs.
export function RecentSearchProvider({ reset, children }: PropsWithChildren<{ reset: boolean }>) {
  const history = useHistory(reset);
  return <RecentSearches.Provider value={history}>{children}</RecentSearches.Provider>;
}

export function useRecentSearches() {
  const history = useContext(RecentSearches);
  if (!history) throw new Error("RecentSearchProvider missing");
  return history;
}

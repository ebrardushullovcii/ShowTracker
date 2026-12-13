import { useIsFocused } from "@react-navigation/native";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { api } from "@/convex/_generated/api";

export function useProfileStats(library: readonly unknown[] | undefined) {
  const focused = useIsFocused();
  const stats = useQuery(api.stats.getUserStats);
  const identity = useQuery(api.stats.getProfileIdentity, stats === null ? {} : "skip");
  const requestRebuild = useMutation(api.stats.requestUserStatsRebuild);
  const requested = useRef<number | "missing" | null>(null);
  const [retryVersion, setRetryVersion] = useState<number | "missing" | null>(null);
  const version = stats === null ? "missing" : stats?.statsStale ? stats.statsRebuiltAt : null;

  useEffect(() => {
    if (version === null) {
      requested.current = null;
      setRetryVersion(null);
      return;
    }
    if (!focused || requested.current === version) return;

    // Only the first watch marks a cached row stale. The existing library
    // subscription also sees the following watches, so reset the timer on
    // each update and let one rebuild pick up the whole burst.
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    const delay = retryVersion === version ? 3000 : version === "missing" ? 0 : 1000;
    const refresh = async () => {
      if (disposed || AppState.currentState !== "active" || requested.current === version) return;
      requested.current = version;
      try {
        await requestRebuild();
      } catch (error) {
        console.error("Failed to request a stats rebuild", error);
        if (requested.current === version) {
          requested.current = null;
          // Another library update may already have disposed this timer.
          // Let the current focused effect schedule one retry for this row.
          setRetryVersion(version);
        }
      }
    };
    const onState = (state: AppStateStatus) => {
      clearTimeout(timer);
      if (state === "active" && requested.current !== version) timer = setTimeout(refresh, delay);
    };
    const subscription = AppState.addEventListener("change", onState);
    onState(AppState.currentState);
    return () => {
      disposed = true;
      clearTimeout(timer);
      subscription?.remove();
    };
  }, [focused, version, library, requestRebuild, retryVersion]);

  return { stats, profileIdentity: stats ?? identity };
}

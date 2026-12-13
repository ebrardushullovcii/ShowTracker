import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import { getPosterGridCellStyle, POSTER_GRID_GAP } from "@/constants/layout";
import { useRecentSearches } from "@/hooks/use-recent-searches";
import { getTrendingTmdb } from "@/lib/api/tmdb";
import { getTrendingAniList } from "@/lib/api/anilist";
import type { NormalizedShow } from "@/lib/api/types";
import { createShowRouteId } from "@/lib/show-route";

type Scope = "all" | NormalizedShow["mediaType"];

// Catalogue trends open the title directly. Only a submitted query or an
// opened search result belongs in the user's recent searches.
function TrendingTitles({ scope, columns }: { scope: Scope; columns: number }) {
  const [items, setItems] = useState<NormalizedShow[]>();
  useEffect(() => {
    let active = true;
    const feed = scope === "anime" ? getTrendingAniList() : getTrendingTmdb(scope, "week");
    feed.then(
      (page) => { if (active) setItems(page.items); },
      () => { if (active) setItems([]); },
    );
    return () => { active = false; };
  }, [scope]);

  if (items?.length === 0) {
    return <Text className="text-sm text-text-secondary">Trending titles are unavailable right now.</Text>;
  }
  return (
    <View>
      <View className="mb-3 flex-row items-center gap-2">
        <Ionicons name="trending-up" size={22} color="#f87171" />
        <Text accessibilityRole="header" className="text-xl font-title tracking-tight text-white">
          {scope === "anime" ? "Trending in anime" : "Trending this week"}
        </Text>
      </View>
      <View className="flex-row flex-wrap" style={{ rowGap: POSTER_GRID_GAP }}>
        {Array.from({ length: items ? Math.min(items.length, columns * 2) : columns }, (_, index) => {
          const show = items?.[index];
          return (
            <View
              key={show ? createShowRouteId(show) : index}
              style={{ ...getPosterGridCellStyle(index, columns), flex: undefined, width: `${100 / columns}%` }}
            >
              {show ? (
                <MediaPosterCard show={show} routeId={createShowRouteId(show)} className="w-full" posterClassName="aspect-[2/3]" />
              ) : (
                <View aria-hidden className="aspect-[2/3] rounded-2xl bg-bg-surface" />
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

type Props = {
  onSearch: (term: string) => void;
  desktop: boolean;
  scope: Scope | "people";
  columns: number;
};

export function SearchShortcuts({ onSearch, desktop, scope, columns }: Props) {
  const { recent, remove, clear } = useRecentSearches();
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      showsVerticalScrollIndicator={false}
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ paddingBottom: 32 }}
    >
      {recent.length > 0 ? (
        <View className="mb-5">
          <View className="mb-1 flex-row items-center justify-between">
            <Text accessibilityRole="header" className="flex-1 text-lg font-title text-white">Recent searches</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear recent searches"
              className="min-h-12 justify-center px-2 active:opacity-60"
              onPress={clear}
            >
              <Text className="text-[15px] font-label text-red-400">Clear</Text>
            </Pressable>
          </View>
          <View className={desktop ? "flex-row flex-wrap gap-2" : "overflow-hidden rounded-[20px] bg-bg-surface"}>
            {recent.map((term, index) => (
              <View key={term} className={desktop
                ? "max-w-[320px] flex-row overflow-hidden rounded-full bg-bg-surface"
                : `flex-row ${index ? "border-t border-white/10" : ""}`}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={"Search for " + term}
                  onPress={() => onSearch(term)}
                  className={`${desktop ? "min-h-11 shrink" : "min-h-[54px] flex-1"} flex-row items-center gap-3 pl-4 pr-1 hover:bg-white/5 active:bg-white/10`}
                >
                  <Ionicons name="time-outline" size={18} color="#a1a1aa" />
                  <Text numberOfLines={desktop ? 1 : 2} className="shrink text-[16px] text-zinc-200">{term}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${term} from recent searches`}
                  onPress={() => remove(term)}
                  className="w-11 items-center justify-center hover:bg-white/5 active:bg-white/10"
                >
                  <Ionicons name="close" size={18} color="#a1a1aa" />
                </Pressable>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {desktop && scope !== "people" ? <TrendingTitles key={scope} scope={scope} columns={columns} /> : null}
      {!desktop && !recent.length ? (
        <Text className="px-3 py-5 text-center text-[15px] text-text-secondary">
          Search by title, actor or director.
        </Text>
      ) : null}
    </ScrollView>
  );
}

import { useCallback } from "react";
import { Link } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { usePeoplePages } from "@/hooks/use-people-pages";
import { searchPeople, type PeopleSource } from "@/lib/api/people";
import type { Person } from "@/lib/people";
import { PersonPhoto } from "./PersonPhoto";

function PersonRow({ person, compact, onOpen }: { person: Person; compact: boolean; onOpen: () => void }) {
  const source = person.id.startsWith("tmdb") ? "TMDB" : "AniList";
  const context = source === "TMDB" ? "Film & TV" : "Anime";
  return (
    <Link push href={{ pathname: "/person/[id]", params: { id: person.id } }} asChild>
      <Pressable
        onPress={onOpen}
        accessibilityRole="link"
        accessibilityLabel={[person.name, context, source, person.detail, person.known, "Open profile"].filter(Boolean).join(", ")}
        className={`min-h-20 flex-row items-center gap-3 rounded-2xl bg-bg-surface p-3 hover:bg-bg-elevated active:opacity-75 ${compact ? "w-[276px] web:lg:w-[352px]" : ""}`}
      >
        <PersonPhoto uri={person.photo} fallbackName={person.name} width={46} height={62} />
        <View className="min-w-0 flex-1 gap-1">
          <Text className="text-base font-title text-text-primary" numberOfLines={1}>
            {person.name}
          </Text>
          <Text className="text-[13px] text-text-secondary" numberOfLines={1}>
            {[compact ? context : person.detail, source].filter(Boolean).join(" · ")}
          </Text>
          {person.known ? (
            <Text className="text-[13px] text-text-secondary" numberOfLines={1}>
              {person.known}
            </Text>
          ) : null}
        </View>
        <Ionicons name="chevron-forward" color="#a1a1aa" size={16} />
      </Pressable>
    </Link>
  );
}

function Group({ source, query, onOpen }: { source: PeopleSource; query: string; onOpen: () => void }) {
  const load = useCallback(
    (n: number, signal: AbortSignal) => searchPeople(source, query, n, signal),
    [source, query],
  );
  const { pages, loading, more, failed, fetchPage } = usePeoplePages(load);
  const people = [...new Map(pages.flatMap((page) => page.items).map((p) => [p.id, p])).values()];
  return (
    <View className="mb-5 gap-2 web:lg:min-w-0 web:lg:flex-1">
      <Text accessibilityRole="header" className="mb-1 text-base font-title text-text-primary">
        {source === "TMDB" ? "Film & TV" : "Anime voice & staff"} · {source}
      </Text>
      {people.map((p) => (
        <PersonRow onOpen={onOpen} key={p.id} person={p} compact={false} />
      ))}
      <Text accessibilityLiveRegion="polite" className="text-xs text-text-secondary">
        {loading
          ? "Searching…"
          : failed
            ? `Couldn’t load people from ${source}.`
            : people.length
              ? `${people.length} ${people.length === 1 ? "match" : "matches"}`
              : "No matches here."}
      </Text>
      {!loading && (failed || more) ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => fetchPage(pages.length + 1)}
          className="min-h-11 justify-center rounded-lg bg-bg-elevated px-4"
        >
          <Text className="text-center text-sm font-bold text-text-primary">
            {failed ? "Retry" : `More from ${source}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Preview({ query, people, seeAll, onOpen }: {
  query: string;
  people: Person[];
  seeAll: () => void;
  onOpen: () => void;
}) {
  const load = useCallback(
    (page: number, signal: AbortSignal) => searchPeople("AniList", query, page, signal),
    [query],
  );
  const { pages } = usePeoplePages(load);
  const items = [...people.slice(0, 3), ...(pages[0]?.items.slice(0, 3) ?? [])];
  if (!items.length) return null;
  return (
    <View className="mb-3">
      <Pressable
        onPress={seeAll}
        accessibilityRole="button"
        accessibilityLabel="See all people"
        className="min-h-11 flex-row items-center justify-between web:lg:justify-start web:lg:gap-5"
      >
        <Text className="text-lg font-title text-text-primary">People</Text>
        <Text className="text-sm font-title text-red-400">See all ›</Text>
      </Pressable>
      {items.length === 1 ? (
        <View className="max-w-[660px]">
          <PersonRow onOpen={onOpen} person={items[0]} compact={false} />
        </View>
      ) : (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 10 }}
        >
          {items.map((p) => (
            <PersonRow onOpen={onOpen} key={p.id} person={p} compact />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

export function PeopleSearch({
  query,
  onOpen,
  seeAll,
  preview,
}: {
  query: string;
  onOpen: () => void;
  seeAll?: () => void;
  preview?: Person[];
}) {
  if (seeAll) return <Preview onOpen={onOpen} key={query} query={query} people={preview ?? []} seeAll={seeAll} />;
  if (!query)
    return (
      <View className="items-center gap-2 py-8">
        <Ionicons name="people-outline" color="#ef4444" size={28} />
        <Text className="text-base font-bold text-text-primary">Find a person</Text>
        <Text className="text-center text-sm text-text-secondary">
          Search by actor, director, voice actor or crew member.
        </Text>
      </View>
    );
  return (
    <ScrollView
      key={query}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingBottom: 32 }}
    >
      <View className="w-full max-w-[1180px] web:lg:flex-row web:lg:gap-5">
        <Group onOpen={onOpen} source="TMDB" query={query} />
        <Group onOpen={onOpen} source="AniList" query={query} />
      </View>
    </ScrollView>
  );
}

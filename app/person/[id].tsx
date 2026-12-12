import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { SheetRouteFrame } from "@/components/Sheet";
import { AppBackButton } from "@/components/AppBackButton";
import { ScreenWrapper } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { PersonPhoto } from "@/components/PersonPhoto";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import { FilterBar } from "@/components/FilterBar";
import { getPosterGridCellStyle, getPosterGridColumnCount } from "@/constants/layout";
import { usePeoplePages } from "@/hooks/use-people-pages";
import { getProfile } from "@/lib/api/people";
import type { MediaType } from "@/lib/api/types";
import { groupCredits, newestFirst, parsePersonId, type Person, type Role, type Work } from "@/lib/people";

function Biography({ person }: { person: Person }) {
  const [expanded, setExpanded] = useState(false);
  const source = person.id.startsWith("tmdb")
    ? "TMDB"
    : person.id.startsWith("anilist")
      ? "AniList"
      : "TVMaze";
  return (
    <View className="gap-4 pb-4 pt-2">
      <View className="flex-row items-center gap-4 pr-6">
        <PersonPhoto width={88} height={120} fallbackName={person.name} uri={person.photo} />
        <View className="min-w-0 flex-1 gap-1.5">
          <Text className="text-[11px] font-black uppercase tracking-widest text-primary">
            {source} · Profile
          </Text>
          <Text accessibilityRole="header" className="font-mono text-2xl font-black text-text-primary">
            {person.name}
          </Text>
          {person.detail ? (
            <Text className="text-sm font-semibold text-text-primary">{person.detail}</Text>
          ) : null}
          {person.born ? (
            <Text className="text-xs leading-5 text-text-secondary">Born {person.born}</Text>
          ) : null}
        </View>
      </View>
      {person.bio ? (
        <View>
          <Text className="text-sm leading-[21px] text-text-secondary">
            {expanded || person.bio.length <= 180
              ? person.bio
              : person.bio.slice(0, 180).replace(/\s+\S*$/, "") + "…"}
          </Text>
          {person.bio.length > 180 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpanded(!expanded)}
              className="min-h-11 self-start justify-center"
            >
              <Text className="text-sm font-bold text-primary">{expanded ? "Show less" : "Read more"}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Title({ work, badge, rail, role }: { work: Work; badge?: string; rail?: boolean; role?: Role }) {
  const labels = role ? (work.roles.get(role) ?? []) : [...work.roles.values()].flat();
  const [expanded, setExpanded] = useState(false);
  return (
    <View className={rail ? "w-28" : "flex-1"}>
      <MediaPosterCard
        show={work.show}
        href={{ pathname: "/show/[id]", params: { id: work.key } }}
        className="w-full"
        posterClassName={rail ? "h-40" : "aspect-[2/3]"}
        stateLabel={badge}
        push
      />
      {!rail ? (
        <View className="mt-1">
          <Text className="text-xs leading-5 text-text-secondary">
            {expanded ? labels.join(" · ") : labels[0]}
          </Text>
          {labels.length > 1 ? (
            <Pressable
              className="min-h-11 justify-center"
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpanded(!expanded)}
            >
              <Text className="text-xs font-bold text-primary">
                {expanded ? "Show less" : `+${labels.length - 1} more`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const mediaLabels = { movie: "Movies", tv: "TV", anime: "Anime" };
function Profile({ id }: { id: string }) {
  const load = useCallback((page: number, signal: AbortSignal) => getProfile(id, page, signal), [id]);
  const { pages, failed, loading, fetchPage, more } = usePeoplePages(load);
  // Large AniList profiles can span dozens of pages. Let the reader opt in to
  // completing the filmography without scrolling to the footer over and over.
  const [completing, setCompleting] = useState(false);
  useFocusEffect(useCallback(() => () => setCompleting(false), []));
  useEffect(() => {
    if (!more || failed) {
      setCompleting(false);
      return;
    }
    if (!completing || loading) return;
    const timer = setTimeout(() => void fetchPage(pages.length + 1), 2100);
    return () => clearTimeout(timer);
  }, [completing, failed, fetchPage, loading, more, pages.length]);
  const person = pages[0]?.person;
  const [type, setType] = useState<MediaType | "All">("All");
  const [role, setRole] = useState<Role | "All">("All");
  const maze = id.startsWith("tvmaze:");
  const [recent, setRecent] = useState(maze);
  const { width } = useWindowDimensions();
  const columns = getPosterGridColumnCount(Math.min(width, 1024) - 40, Platform.OS === "web");
  const tracked = useQuery(api.shows.getTrackedIds, maze ? "skip" : {});
  const badges = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tracked ?? []) {
      const key =
        t.mediaType === "anime" ? `anilist:anime:${t.anilistId}` : `tmdb:${t.mediaType}:${t.tmdbId}`;
      map.set(key, t.status === "completed" ? "Watched" : "Added");
    }
    return map;
  }, [tracked]);

  const works = useMemo(() => groupCredits(pages.flatMap((p) => p.credits)), [pages]);
  const popular = useMemo(
    () => works.slice().sort((a, b) => b.weight - a.weight || newestFirst(a, b)),
    [works],
  );
  const known = popular
    .filter((w) => w.show.posterUrl && [...w.roles.keys()].some((r) => r !== "Appearances"))
    .slice(0, 7);
  const byType = popular.filter((w) => type === "All" || w.show.mediaType === type);
  const results = byType.filter((w) => role === "All" || w.roles.has(role));
  if (recent) results.sort(newestFirst);
  const types = [...new Set(works.map((w) => w.show.mediaType))];
  const roleCounts = new Map<Role, number>();
  for (const work of byType) {
    for (const job of work.roles.keys()) roleCounts.set(job, (roleCounts.get(job) ?? 0) + 1);
  }
  const roles = [...roleCounts.keys()].sort((a, b) => roleCounts.get(b)! - roleCounts.get(a)!);
  const trackedCount = results.filter((w) => badges.has(w.key)).length;
  const partial = pages[0]?.partial;
  const footer = (
    <View className="items-center gap-2 py-5">
      {loading ? <BrandLoader compact /> : null}
      {failed || partial ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-warning">
          {person ? "Some credits couldn’t load." : "Couldn’t load this profile."}
        </Text>
      ) : null}
      {!loading && !completing && (failed || partial || more) ? (
        <Pressable
          className="min-h-11 justify-center rounded-full border border-border-bright bg-bg-elevated px-5"
          accessibilityRole="button"
          onPress={() => fetchPage(partial ? 1 : pages.length + 1)}
        >
          <Text className="text-sm font-bold text-text-primary">
            {failed || partial ? "Retry" : "Load more credits"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
  if (!person) return <View className="flex-1 justify-center">{footer}</View>;
  return (
    <FlashList
      data={results}
      numColumns={columns}
      keyExtractor={(work) => work.key}
      contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 40 }}
      ListHeaderComponent={
        <View>
          <Biography key={id} person={person} />
          {known.length ? (
            <View className="mb-5">
              <Text accessibilityRole="header" className="mb-3 text-lg font-black text-text-primary">
                {maze ? "Highlights" : "Known for"}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 12 }}
              >
                {known.map((work) => (
                  <Title key={work.key} work={work} badge={badges.get(work.key)} rail />
                ))}
              </ScrollView>
            </View>
          ) : null}
          <View className="mb-3 border-t border-border-default pt-3">
            <View className="flex-row items-center justify-between" style={{ paddingRight: width >= 1024 ? 36 : 0 }}>
              <Text accessibilityRole="header" className="text-lg font-black text-text-primary">
                Filmography
              </Text>
              {!maze && works.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    recent ? "Newest first, switch to popular" : "Popular first, switch to newest"
                  }
                  className="min-h-11 justify-center px-2"
                  onPress={() => setRecent(!recent)}
                >
                  <Text className="text-sm font-semibold text-primary">
                    {recent ? "Newest ↓" : "Popular ↓"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <Text accessibilityLiveRegion="polite" className="text-xs text-text-secondary">
              {results.length} {results.length === 1 ? "title" : "titles"}
              {trackedCount ? ` · ${trackedCount} in your library` : ""}
              {more || partial ? " · Filters and sort apply to loaded credits" : ""}
            </Text>
            {more ? (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 self-start justify-center"
                onPress={() => {
                  if (!completing) void fetchPage(pages.length + 1);
                  setCompleting(!completing);
                }}
              >
                <Text className="text-sm font-semibold text-primary">
                  {completing ? "Pause loading" : failed ? "Retry remaining credits" : "Load all credits"}
                </Text>
              </Pressable>
            ) : null}
            {types.length > 1 ? (
              <FilterBar<MediaType | "All">
                className="mt-3"
                showScrollAffordance
                value={type}
                onValueChange={(v) => {
                  setType(v);
                  setRole("All");
                }}
                options={[
                  { value: "All", label: "All", count: works.length },
                  ...types.map((value) => ({
                    value,
                    label: mediaLabels[value],
                    count: works.filter((w) => w.show.mediaType === value).length,
                  })),
                ]}
              />
            ) : null}
            {roles.length > 1 ? (
              <FilterBar<Role | "All">
                className="mt-2"
                wrap={width >= 920}
                showScrollAffordance
                value={role}
                onValueChange={setRole}
                options={[
                  { value: "All", label: "All roles" },
                  ...roles.map((value) => ({
                    value,
                    label: value,
                    count: roleCounts.get(value),
                  })),
                ]}
              />
            ) : null}
          </View>
        </View>
      }
      renderItem={({ item, index }) => (
        <View style={getPosterGridCellStyle(index, columns)} className="pb-5">
          <Title
            key={item.key}
            work={item}
            badge={badges.get(item.key)}
            role={role === "All" ? undefined : role}
          />
        </View>
      )}
      ListEmptyComponent={<Text className="text-sm text-text-secondary">No titles to show here.</Text>}
      ListFooterComponent={footer}
    />
  );
}

export default function PersonRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const [overlay] = useState(() => (navigation.getState()?.index ?? 0) > 0);
  const body = parsePersonId(id) ? (
    <Profile key={id} id={id} />
  ) : (
    <Text className="p-6 text-text-primary">This profile link is invalid.</Text>
  );
  if (Platform.OS === "web" && overlay) {
    return (
      <SheetRouteFrame
        label="Person profile"
        closeLabel="Close profile"
        onClose={() => router.back()}
        alignEnd
        maxWidth={1024}
      >
        <View className="min-h-0 flex-1">{body}</View>
      </SheetRouteFrame>
    );
  }
  return (
    <ScreenWrapper contentClassName="flex-1">
      <AppBackButton fallbackHref="/find" className="ml-4 mt-2 self-start" />
      {body}
    </ScreenWrapper>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Sheet, SheetRouteFrame, SheetScrollView } from "@/components/Sheet";
import { DetailTitleBar, useDetailTitle } from "@/components/DetailTitle";
import { ScreenWrapper } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { PersonPhoto } from "@/components/PersonPhoto";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import { Ionicons } from "@expo/vector-icons";
import { SheetHeader } from "@/components/SheetHeader";
import { SegmentedControl } from "@/components/SegmentedControl";
import { selectionKeys } from "@/lib/selection-keys";
import { getPosterGridCellStyle, getPosterGridColumnCount } from "@/constants/layout";
import { TITLE_BAR_HEIGHT } from "@/components/ScrollEdge";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { usePeoplePages } from "@/hooks/use-people-pages";
import { getProfile } from "@/lib/api/people";
import type { MediaType } from "@/lib/api/types";
import { groupCredits, newestFirst, parsePersonId, type Person, type Role, type Work } from "@/lib/people";

function Biography({ person }: { person: Person }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-4 pb-4 pt-2">
      <View className="flex-row items-center gap-4 pr-6">
        <PersonPhoto width={88} height={120} fallbackName={person.name} uri={person.photo} />
        <View className="min-w-0 flex-1 gap-1.5">
          <Text accessibilityRole="header" className="text-[28px] font-display tracking-tight text-text-primary">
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
          <Text className="text-[16px] leading-[24px] text-text-secondary">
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
        routeId={work.key}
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
function Profile({
  id,
  onName,
  overlay,
  onScroll,
}: {
  id: string;
  overlay: boolean;
  onName: (name: string) => void;
  onScroll: ReturnType<typeof useDetailTitle>["onScroll"];
}) {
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
  useEffect(() => onName(person?.name ?? ""), [onName, person?.name]);
  const [type, setType] = useState<MediaType | "All">("All");
  const [rolesOpen, setRolesOpen] = useState(false);
  const [role, setRole] = useState<Role | "All">("All");
  const maze = id.startsWith("tvmaze:");
  const [recent, setRecent] = useState(maze);
  const { width } = useWindowDimensions();
  const columns = getPosterGridColumnCount(Math.min(width, 1024) - 32, Platform.OS === "web");
  const tracked = useQuery(api.shows.getTrackedIds, maze ? "skip" : {});
  const badges = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tracked ?? []) {
      const key = t.mediaType === "anime" ? `anilist:anime:${t.anilistId}` : `tmdb:${t.mediaType}:${t.tmdbId}`;
      map.set(key, t.status === "completed" ? "Watched" : "Added");
    }
    return map;
  }, [tracked]);

  const works = useMemo(() => groupCredits(pages.flatMap((p) => p.credits)), [pages]);
  const popular = useMemo(
    () => works.slice().sort((a, b) => b.weight - a.weight || newestFirst(a, b)),
    [works]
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
      extraData={results}
      renderScrollComponent={overlay ? SheetScrollView : undefined}
      onScroll={onScroll}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator={false}
      numColumns={columns}
      keyExtractor={(work) => work.key}
      contentContainerStyle={{
        paddingHorizontal: 16, paddingBottom: 40,
        paddingTop: !overlay ? 0 : Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT ? 12 : TITLE_BAR_HEIGHT,
      }}
      ListHeaderComponent={
        <View>
          <Biography key={id} person={person} />
          {known.length ? (
            <View className="mb-5">
              <Text accessibilityRole="header" className="mb-3 text-lg font-title text-text-primary">
                {maze ? "Highlights" : "Known for"}
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
                {known.map((work) => (
                  <Title key={work.key} work={work} badge={badges.get(work.key)} rail />
                ))}
              </ScrollView>
            </View>
          ) : null}
          <View className="mb-1 border-t border-border-default pt-2">
            <View
              className="flex-row items-center justify-between"
              style={{ paddingRight: width >= 1024 ? 36 : 0 }}
            >
              <Text accessibilityRole="header" className="text-lg font-title text-text-primary">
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
              <SegmentedControl<MediaType | "All">
                className="mt-1"
                value={type}
                onValueChange={(v) => {
                  setType(v);
                  setRole("All");
                }}
                options={["All" as const, ...types].map((value) => {
                  const label = value === "All" ? "All" : mediaLabels[value];
                  const count = value === "All" ? works.length : works.filter((w) => w.show.mediaType === value).length;
                  return { value, label, count, accessibilityLabel: `${label}, ${count} ${count === 1 ? "title" : "titles"}` };
                })}
              />
            ) : null}
            <View className="mt-1 min-h-11 flex-row flex-wrap items-center justify-between gap-x-2">
              <Text accessibilityLiveRegion="polite" className="shrink text-[13px] text-text-secondary">
                {results.length} {results.length === 1 ? "title" : "titles"}
                {trackedCount ? ` · ${trackedCount} in library` : ""}
              </Text>
              {roles.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={"Filter by role, " + (role === "All" ? "All roles" : role)}
                  accessibilityState={{ expanded: rolesOpen }}
                  aria-expanded={rolesOpen}
                  onPress={() => setRolesOpen(true)}
                  className="min-h-11 flex-row items-center gap-1 active:opacity-60"
                >
                  <Text className="text-[15px] font-title text-red-400">
                    {role === "All" ? "All roles" : role}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color="#f87171" />
                </Pressable>
              ) : null}
            </View>
            {more || partial ? (
              <Text className="text-[13px] text-text-secondary">Filters and sort apply to loaded credits.</Text>
            ) : null}
            <Sheet visible={rolesOpen} onClose={() => setRolesOpen(false)} label="Filter by role" size="auto">
              <SheetHeader
                title="Filter by role"
                onClose={() => setRolesOpen(false)}
                closeLabel="Close roles"
              />
              <SheetScrollView contentContainerClassName="p-dialog-gutter">
                <View className="overflow-hidden rounded-[20px] bg-bg-base">
                  {(["All", ...roles] as const).map((value, i) => (
                    <Pressable
                      key={value}
                      accessibilityRole="radio"
                      {...selectionKeys}
                      aria-checked={role === value}
                      accessibilityState={{ checked: role === value }}
                      onPress={() => {
                        setRole(value);
                        setRolesOpen(false);
                      }}
                      className={`min-h-14 flex-row items-center gap-3 px-4 py-2 active:bg-bg-elevated ${i ? "border-t border-white/10" : ""}`}
                    >
                      <Text className="flex-1 text-base font-medium text-white">
                        {value === "All" ? "All roles" : value}
                      </Text>
                      <Text className="text-sm text-text-secondary">
                        {value === "All" ? byType.length : roleCounts.get(value)}
                      </Text>
                      <View className="w-5">
                        {role === value ? <Ionicons name="checkmark" size={20} color="#f87171" /> : null}
                      </View>
                    </Pressable>
                  ))}
                </View>
              </SheetScrollView>
            </Sheet>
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
  const [name, setName] = useState("");
  const { compactTitle, onScroll } = useDetailTitle(name, 64);
  const body = parsePersonId(id) ? (
    <Profile key={id} id={id} overlay={overlay} onName={setName} onScroll={onScroll} />
  ) : (
    <Text className="p-6 text-text-primary">This profile link is invalid.</Text>
  );
  if (overlay) {
    return (
      <SheetRouteFrame
        label="Person profile"
        compactTitle={compactTitle}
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
      <DetailTitleBar backHref="/find">{compactTitle}</DetailTitleBar>
      {body}
    </ScreenWrapper>
  );
}

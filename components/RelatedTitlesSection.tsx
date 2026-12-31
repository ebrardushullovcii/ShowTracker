import { Ionicons } from "@expo/vector-icons";
import { useConvex, useQuery } from "convex/react";
import { LinearGradient } from "expo-linear-gradient";
import { Link } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { api } from "@/convex/_generated/api";
import { getTmdbCollectionMovies } from "@/lib/api/collections";
import { toHttpsImageUrl } from "@/lib/image-url";
import {
  continuesStory,
  franchiseLabel,
  titleWithin,
  withCollection,
  type FranchiseItem,
  type RelationTone,
} from "@/lib/recommendations/franchise";
import { trackedTitleStates } from "@/lib/trailers/candidates";

const TONES: Record<RelationTone, { background: string; border: string; text: string }> = {
  spinoff: { background: "rgba(12,46,64,0.92)", border: "rgba(56,189,248,0.4)", text: "#7dd3fc" },
  revival: { background: "rgba(69,20,22,0.92)", border: "rgba(239,68,68,0.42)", text: "#fca5a5" },
  movie: { background: "rgba(66,49,16,0.92)", border: "rgba(251,191,36,0.38)", text: "#fde68a" },
  neutral: { background: "rgba(24,24,27,0.88)", border: "rgba(255,255,255,0.2)", text: "#e4e4e7" },
};

function RelationPill({ label, tone }: { label: string; tone: RelationTone }) {
  const { background, border, text } = TONES[tone];
  return (
    <View
      className="max-w-full self-start rounded-md border px-1.5 py-0.5"
      style={{ backgroundColor: background, borderColor: border }}
    >
      <Text className="text-[10px] font-title" style={{ color: text }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function InLibrary({ size = 21 }: { size?: number }) {
  return (
    <View
      className="items-center justify-center rounded-full border"
      style={{ width: size, height: size, backgroundColor: "rgba(9,9,11,0.82)", borderColor: "rgba(52,211,153,0.6)" }}
    >
      <Ionicons name="checkmark" size={size * 0.62} color="#34d399" />
    </View>
  );
}

function Artwork({ title, posterUrl }: { title: string; posterUrl?: string | null }) {
  const uri = toHttpsImageUrl(posterUrl);
  return uri ? (
    <Image source={{ uri }} className="h-full w-full" resizeMode="cover" />
  ) : (
    <View className="h-full items-center justify-center px-2">
      <Text className="text-center text-[11px] font-label text-text-secondary" numberOfLines={3}>
        {title}
      </Text>
    </View>
  );
}

export function RelatedHeading({ title, count, children }: { title: string; count: number; children?: ReactNode }) {
  return (
    <View className="mb-3 flex-row items-center justify-between gap-3">
      <Text
        accessibilityRole="header"
        className="shrink text-xl text-text-primary"
        style={{ fontFamily: "Manrope_800ExtraBold", letterSpacing: -0.4 }}
      >
        {title}
      </Text>
      <View className="flex-row items-center gap-1">
        <Text className="text-xs font-label text-text-secondary">
          {count} {count === 1 ? "title" : "titles"}
        </Text>
        {children}
      </View>
    </View>
  );
}

/** A row of posters without a frame. On a phone it runs to both edges of the screen. */
export function RelatedRail({ bleed, children }: { bleed: boolean; children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={Platform.OS === "web" && !bleed}
      className={bleed ? "-mx-page-gutter" : undefined}
      contentContainerStyle={{ gap: 10, paddingHorizontal: bleed ? 16 : 0, paddingBottom: bleed ? 0 : 8 }}
    >
      {children}
    </ScrollView>
  );
}

export function RelatedPosterCard({
  title,
  posterUrl,
  meta,
  pill,
  tracked = false,
  corner,
  footer,
}: {
  title: string;
  posterUrl?: string | null;
  meta: string;
  pill?: { label: string; tone: RelationTone } | null;
  tracked?: boolean;
  corner?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <View className="w-[106px] gap-1.5">
      <View className="relative h-[158px] w-[106px] overflow-hidden rounded-[13px] border border-white/[0.08] bg-bg-elevated">
        <Artwork title={title} posterUrl={posterUrl} />
        {pill ? (
          <>
            <LinearGradient
              pointerEvents="none"
              colors={["rgba(9,9,11,0)", "rgba(9,9,11,0.88)"]}
              style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 56 }}
            />
            <View className="absolute bottom-1.5 left-1.5 right-1.5">
              <RelationPill {...pill} />
            </View>
          </>
        ) : null}
        {corner ? <View className="absolute left-1.5 top-1.5">{corner}</View> : null}
        {tracked ? (
          <View className="absolute right-1.5 top-1.5">
            <InLibrary />
          </View>
        ) : null}
      </View>
      <View className="gap-0.5">
        <Text className="text-xs font-title text-text-primary" numberOfLines={2}>
          {title}
        </Text>
        <Text className="text-[11px] text-text-secondary" numberOfLines={1}>
          {meta}
        </Text>
        {footer}
      </View>
    </View>
  );
}

const metaOf = (item: FranchiseItem) =>
  `${item.firstAired?.slice(0, 4) || "TBA"} · ${item.mediaType === "movie" ? "Movie" : "TV"}`;

function RelatedLink({ item, tracked, children }: { item: FranchiseItem; tracked: boolean; children: ReactNode }) {
  const label = [item.title, franchiseLabel(item.relation).label, metaOf(item), tracked ? "In your library" : null];
  return (
    <Link href={{ pathname: "/show/[id]", params: { id: `tmdb:${item.mediaType}:${item.tmdbId}` } }} asChild>
      <Pressable accessibilityLabel={label.filter(Boolean).join(", ")} className="active:opacity-80">
        {children}
      </Pressable>
    </Link>
  );
}

function RelatedTitles({ items, title, bleed }: { items: readonly FranchiseItem[]; title: string; bleed: boolean }) {
  // Asked only where there is something to mark. For You and Trailers share the answer.
  const library = useQuery(api.shows.getTrackedIds, {});
  const states = useMemo(() => trackedTitleStates(library ?? []), [library]);
  const isTracked = (item: FranchiseItem) => {
    const state = states.get(`${item.mediaType}:${item.tmdbId}`);
    return state !== undefined && state !== "dropped";
  };

  if (items.length === 1) {
    const [item] = items;
    const tracked = isTracked(item);
    return (
      <View className="mt-8">
        <RelatedHeading title={continuesStory(item.relation) ? "Continues in" : "Related"} count={1} />
        <RelatedLink item={item} tracked={tracked}>
          <View className="flex-row items-center gap-3 rounded-[18px] border border-white/[0.08] bg-bg-surface p-2.5">
            <View className="h-[84px] w-[56px] overflow-hidden rounded-[10px] bg-bg-elevated">
              <Artwork title={item.title} posterUrl={item.posterUrl} />
            </View>
            <View className="min-w-0 flex-1 gap-1">
              <RelationPill {...franchiseLabel(item.relation)} />
              <Text className="text-[14px] font-title leading-[18px] text-text-primary" numberOfLines={2}>
                {item.title}
              </Text>
              <Text className="text-xs text-text-secondary" numberOfLines={1}>
                {metaOf(item)}
              </Text>
            </View>
            {tracked ? <InLibrary size={22} /> : null}
            <Ionicons name="chevron-forward" size={17} color="#71717a" />
          </View>
        </RelatedLink>
      </View>
    );
  }

  return (
    <View className="mt-8">
      <RelatedHeading title="Related" count={items.length} />
      <RelatedRail bleed={bleed}>
        {items.map((item) => {
          const tracked = isTracked(item);
          return (
            <RelatedLink key={`${item.mediaType}:${item.tmdbId}`} item={item} tracked={tracked}>
              <RelatedPosterCard
                title={titleWithin(item.title, title)}
                posterUrl={item.posterUrl}
                meta={metaOf(item)}
                pill={franchiseLabel(item.relation)}
                tracked={tracked}
              />
            </RelatedLink>
          );
        })}
      </RelatedRail>
    </View>
  );
}

/**
 * The revivals, spin-offs and films that belong with this title, and for a
 * movie the rest of its series. Takes no space until there is one, and stays
 * away when they cannot be loaded. Give it a `key` per title.
 */
export function RelatedTitlesSection({
  mediaType,
  tmdbId,
  title,
  bleed,
}: {
  mediaType: "tv" | "movie";
  tmdbId: number;
  title: string;
  bleed: boolean;
}) {
  const convex = useConvex();
  const [items, setItems] = useState<readonly FranchiseItem[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    let verified: readonly FranchiseItem[] = [];
    let collection: readonly FranchiseItem[] = [];
    const show = () => {
      if (!controller.signal.aborted) setItems(mediaType === "movie" ? withCollection(verified, collection, tmdbId) : verified);
    };
    // Each is shown as it comes: without a connection to one, the other still counts.
    convex
      .query(api.franchises.getRelatedForTitle, { mediaType, tmdbId })
      .then((related) => {
        verified = related.items;
        show();
      })
      .catch(() => {});
    if (mediaType === "movie") {
      getTmdbCollectionMovies(tmdbId, controller.signal)
        .then((movies) => {
          collection = movies;
          show();
        })
        .catch(() => {});
    }
    return () => controller.abort();
  }, [convex, mediaType, tmdbId]);

  return items.length ? <RelatedTitles items={items} title={title} bleed={bleed} /> : null;
}

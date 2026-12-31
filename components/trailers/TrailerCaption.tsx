import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { franchiseReason, isFranchiseRelation } from "@/lib/recommendations/franchise";
import { trailerBucket } from "@/lib/trailers/filter";
import { releaseLabel } from "@/lib/trailers/layout";
import type { TrailerFeedItem, TrailerReason, TrailerReturn } from "@/lib/trailers/types";

function reasonText({ title, relation }: TrailerReason) {
  if (isFranchiseRelation(relation)) return franchiseReason(relation, title);
  if (relation === "favorite") return `Because ${title} is a favorite`;
  if (relation === "planned") return `Because ${title} is on your list`;
  if (relation === "liked") return `Because you liked ${title}`;
  return `Because you watched ${title}`;
}

function returningText({ season }: TrailerReturn) {
  return season ? "New season of a show you watch" : "New episodes of a show you watch";
}

function runtimeLabel(minutes: number | undefined) {
  if (!minutes) return null;
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * Why this title, its own logo, what it is, and what it is about. Opens the title's
 * page. Under it, whose video this is on YouTube, where the picture does not say so.
 */
export function TrailerCaption({
  item,
  wide,
  width,
  credit,
  onOpen,
  onCredit,
  standalone = false,
}: {
  item: TrailerFeedItem;
  wide: boolean;
  width: number;
  credit: { title: string; channel: string } | null;
  onOpen?: () => void;
  onCredit?: () => void;
  /** Shown inside Show Details: omit feed reasons, synopsis and the Open Details link. */
  standalone?: boolean;
}) {
  const { show, art, reason, returning } = item;
  const why = standalone ? null : returning ? returningText(returning) : reason ? reasonText(reason) : null;
  const [logoFailed, setLogoFailed] = useState(false);
  const logo = logoFailed ? undefined : art?.logo;
  const maxWidth = Math.min(width, wide ? 340 : 250);
  const maxHeight = wide ? 92 : 84;
  const logoWidth = logo ? Math.min(maxWidth, maxHeight * logo.aspect) : 0;

  const kind = { movie: "Movie", tv: "Series", anime: "Anime" }[trailerBucket(item)];
  const meta = [
    returning ? (returning.season ? `Season ${returning.season}` : null) : kind,
    returning
      ? releaseLabel(returning.airs, Date.now(), "returning")
      : releaseLabel(show.firstAired, Date.now(), show.mediaType === "movie" ? "movie" : "tv"),
    typeof show.rating === "number" && show.rating > 0 ? `★ ${show.rating.toFixed(1)}` : null,
    show.mediaType === "movie" ? runtimeLabel(item.runtimeMinutes) : null,
    show.genres?.[0] ?? null,
  ].filter(Boolean);
  const blurb = standalone ? null : show.overview?.trim() || item.tagline;

  const heading = (
    <>
      {why ? (
        <View className="mb-2.5 flex-row items-start gap-1.5">
          <Ionicons name={returning ? "tv" : "sparkles"} size={13} color={returning ? "#ef4444" : "#fbbf24"} style={{ marginTop: 3 }} />
          <Text className="flex-1 text-[13px] leading-[18px] font-label text-white/90" style={shadow} numberOfLines={2}>
            {why}
          </Text>
        </View>
      ) : null}
      {logo ? (
        <Image
          accessible={false}
          source={{ uri: logo.url }}
          resizeMode="contain"
          fadeDuration={0}
          onError={() => setLogoFailed(true)}
          style={{ width: logoWidth, height: logoWidth / logo.aspect }}
        />
      ) : (
        <Text
          accessibilityRole="header"
          className={`font-display text-white ${wide ? "text-[32px] leading-[38px]" : "text-[26px] leading-[31px]"}`}
          style={shadow}
          numberOfLines={2}
        >
          {show.title}
        </Text>
      )}
      {meta.length ? (
        <View className="mt-3 flex-row items-center gap-1">
          <Text className="shrink text-[13px] font-label text-white" style={shadow} numberOfLines={1}>
            {meta.join("  ·  ")}
          </Text>
          {!standalone && onOpen ? <Ionicons name="chevron-forward" size={14} color="#ffffff" /> : null}
        </View>
      ) : null}
      {blurb ? (
        <Text className="mt-1.5 text-[14px] leading-[20px] text-white/75" style={shadow} numberOfLines={2}>
          {blurb}
        </Text>
      ) : null}
    </>
  );

  return (
    <View style={{ width }}>
      {standalone || !onOpen ? (
        <View>{heading}</View>
      ) : (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`${show.title}. ${why ? `${why}. ` : ""}Open details`}
          onPress={onOpen}
          className="active:opacity-75"
        >
          {heading}
        </Pressable>
      )}
      {credit ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`${credit.title}${credit.channel ? ` by ${credit.channel}` : ""}. Open on YouTube`}
          onPress={onCredit}
          hitSlop={{ top: 4, bottom: 10, right: 12 }}
          className="mt-2 flex-row items-center gap-1.5 self-start active:opacity-75"
        >
          <Ionicons name="logo-youtube" size={13} color="#ffffffbf" />
          <Text className="shrink text-[12px] leading-[16px] text-white/60" style={shadow} numberOfLines={1}>
            {[credit.channel, credit.title].filter(Boolean).join("  ·  ")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const shadow = { textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 8, textShadowOffset: { width: 0, height: 1 } };

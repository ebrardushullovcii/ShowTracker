import { Ionicons } from "@expo/vector-icons";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";

import { api } from "@/convex/_generated/api";
import { isPostponedListing, receiptFor, type EpisodeRecord, type ListingReceipt, type ListingState } from "@/lib/tracking/release-matching";

export type ListingDetails = {
  window: ListingState;
  receipts: ListingReceipt[];
  released: number;
  title: string;
  image?: string;
};

function numberLabel(e: EpisodeRecord) {
  return "S" + e.season + " E" + e.episode;
}

function watchDate(day: string, exact?: number) {
  return new Date(exact ?? Date.parse(day)).toLocaleDateString(undefined, {
    month: "short", day: "numeric", year: "numeric",
    ...(exact ? { hour: "numeric", minute: "2-digit" } : { timeZone: "UTC" }),
  });
}

const realTitle = (title?: string) => title && !/^(episode\s*\d+|tba|tbd)$/i.test(title) ? title : "";

type Props = {
  details: ListingDetails;
  now: number;
  postponed?: { season: number; episode: number; date: number }[];
  onMatched: () => void;
};

export function EpisodeListingPanel({ details, now, postponed, onMatched }: Props) {
  const { window: listing, receipts, released } = details;
  const { group, phase } = listing;
  const toggle = useMutation(api.shows.setListingWatched);
  const assign = useMutation(api.shows.matchListingWatch);
  const [working, setWorking] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [choices, setChoices] = useState<number[]>([]);
  const [error, setError] = useState("");
  const review = phase === "review";
  const withdrawn = phase === "withdrawn";
  const rows = phase === "matched" ? [] : group.episodes.filter((e, i) => {
    if (receiptFor(receipts, group, e)) return true;
    if (isPostponedListing(group, i, postponed, now)) return false;
    return phase === "waiting" && listing.ready && !listing.targets.length &&
      now >= Date.parse(e.day) - 14 * 3600000;
  });
  const orphaned = receipts.filter(r =>
    !group.episodes.some(e => r.tvmazeId === group.tvmazeId && r.episodeId === e.id));
  if (!rows.length && !orphaned.length) return null;

  const save = async (id: number, action: () => Promise<unknown>) => {
    if (working !== null) return;
    try {
      setWorking(id);
      setError("");
      await action();
      setChoices([]);
      setConfirm(null);
    } catch (reason) {
      setError(reason instanceof ConvexError && typeof reason.data === "string" ? reason.data :
        "We couldn’t save that change. Please try again.");
    } finally {
      setWorking(null);
    }
  };

  return (
    <View className="mb-5 overflow-hidden rounded-[20px] border border-border-bright bg-bg-surface px-4 py-4">
      <View className="flex-row items-center gap-2">
        <Ionicons name={review ? "git-compare-outline" : "time-outline"} size={18} color="#38bdf8" />
        <Text className="font-title text-base text-text-primary">
          {!rows.length ? "Saved from earlier listing" : review ? "Match your watch" : withdrawn ? "Release changed" : "Early listing"}
        </Text>
      </View>
      <Text className="mt-1 text-sm leading-5 text-text-secondary">
        {!rows.length ? "An earlier listing was replaced. Your saved watch stays here until you remove it." :
          review ? "The episode list changed. Choose the parts you watched, or leave your watch saved for later." :
          withdrawn ? "The original listing moved. Your watch is still saved." :
          "Full details are on the way. We’ll keep your watch even if the episode number changes."}
      </Text>
      {rows.map(e => {
        const receipt = receiptFor(receipts, group, e);
        const early = e.availableAt > now;
        const expanded = confirm === e.id;
        const source = { tmdbId: group.tmdbId, tvmazeId: group.tvmazeId, episodeId: e.id };
        const image = e.image || details.image;
        const candidates = review && receipt ? listing.targets.filter((t, i) =>
          group.previous + i < released && Date.parse(t.day) <= now && t.day > group.anchor.day &&
          Math.abs(Date.parse(t.day) - Date.parse(receipt.day)) <= 86400000) : [];
        const selected = candidates.filter(t => choices.includes(t.id));
        // A viewer who has to pick the right part needs the title they watched.
        const name = realTitle(e.title) || realTitle(receipt?.label);
        function watch() {
          if (!receipt && early && !expanded) {
            setConfirm(e.id);
            return;
          }
          void save(e.id, () => toggle({
            ...source, availableAt: e.availableAt, watched: !receipt,
            ...(early && !receipt && { confirmedEarly: true }),
            ...(receipt && { originalWatch: receipt.watchedAt }),
          }));
        }
        return (
          <View key={e.id} className="mt-3 border-t border-border-bright pt-3">
            <View className="flex-row items-center gap-3">
              {image && <Image source={{ uri: image }} resizeMode="cover" className="h-16 w-24 rounded-xl bg-bg-elevated" />}
              <View className="flex-1 gap-1">
                <Text className="font-semibold text-text-primary">{numberLabel(e)}{name ? " · " + name : ""}</Text>
                <Text className="text-[13px] text-text-secondary">
                  {watchDate(e.day, e.precise ? e.availableAt : undefined)}
                  {e.runtime ? " · " + e.runtime + " min" : ""}
                </Text>
                {!e.precise && <Text className="text-xs text-text-secondary">Time unconfirmed</Text>}
              </View>
            </View>
            {!!e.summary && <Text numberOfLines={4} className="mt-2 text-sm leading-5 text-text-secondary">{e.summary}</Text>}
            {receipt && (
              <Text className="mt-2 text-sm text-success">
                Watched {new Date(receipt.watchedAt).toLocaleDateString()}
              </Text>
            )}
            {review && receipt && candidates.length > 0 && (
              <View className="mt-2">
                {candidates.map(t => {
                  const checked = expanded && choices.includes(t.id);
                  return (
                    <Pressable key={t.id} accessibilityRole="checkbox" accessibilityState={{ checked }}
                      disabled={working !== null} className="min-h-12 flex-row items-center gap-3 py-2"
                      onPress={() => {
                        setConfirm(e.id);
                        setChoices(checked ? choices.filter(n => n !== t.id) : expanded ? [...choices, t.id] : [t.id]);
                      }}>
                      <Ionicons name={checked ? "checkbox" : "square-outline"} size={21} color={checked ? "#34d399" : "#a1a1aa"} />
                      <Text className="flex-1 text-sm text-text-primary">{numberLabel(t)}{t.title ? " · " + t.title : ""}</Text>
                    </Pressable>
                  );
                })}
                {expanded && !!selected.length && (
                  <Pressable accessibilityRole="button" disabled={working !== null}
                    className="min-h-12 items-center justify-center rounded-xl bg-primary/20 px-3 active:bg-primary/30"
                    onPress={() => void save(e.id, async () => {
                      await assign({ ...source, originalWatch: receipt.watchedAt,
                        targets: selected.map(({ season, episode, id }) => ({ season, episode, id })) });
                      onMatched();
                    })}>
                    <Text className="font-semibold text-text-primary">Apply to {selected.map(numberLabel).join(", ")}</Text>
                  </Pressable>
                )}
              </View>
            )}
            {!receipt && expanded && early && (
              <Text className="mt-3 text-sm text-text-primary">
                {e.precise ? "This is before the listed airtime." : "The release time hasn’t been confirmed."} Have you already seen this episode?
              </Text>
            )}
            <View className="mt-3 flex-row items-center gap-3">
              {!receipt && expanded && early && (
                <Pressable accessibilityRole="button" onPress={() => setConfirm(null)}
                  className="min-h-12 justify-center px-2">
                  <Text className="font-medium text-text-secondary">Cancel</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" disabled={working !== null} onPress={watch}
                accessibilityLabel={(receipt ? "Undo watch " : early ? expanded ? "Confirm early watch " : "Watched early? " : "Mark watched ") + numberLabel(e)}
                className={receipt
                  ? "min-h-12 flex-1 items-center justify-center rounded-xl bg-bg-elevated px-3 active:bg-bg-hover"
                  : "min-h-12 flex-1 items-center justify-center rounded-xl border border-primary/40 bg-primary/15 px-3 active:bg-primary/25"}>
                <Text className="font-semibold text-text-primary">{working === e.id ? "Saving…" :
                  receipt ? "Undo watch" : early ? expanded ? "Yes, I watched it" : "Watched early?" : "Mark watched"}</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
      {orphaned.map(r => (
        <View key={`${r.tvmazeId}:${r.episodeId}`} className="mt-3 border-t border-border-bright pt-3">
          <View className="gap-1">
            <Text className="font-semibold text-text-primary">
              S{r.season} E{r.episode}{r.label ? " · " + r.label : ""}
            </Text>
            <Text className="text-[13px] text-text-secondary">{watchDate(r.day)}</Text>
            <Text className="text-sm text-success">
              Watched {new Date(r.watchedAt).toLocaleDateString()}
            </Text>
          </View>
          <View className="mt-3 flex-row items-center gap-3">
            <Pressable accessibilityRole="button" disabled={working !== null}
              accessibilityLabel={`Undo watch S${r.season} E${r.episode}`}
              onPress={() => void save(r.episodeId, () => toggle({
                tmdbId: group.tmdbId, tvmazeId: r.tvmazeId, episodeId: r.episodeId,
                availableAt: Date.parse(r.day), watched: false, originalWatch: r.watchedAt,
              }))}
              className="min-h-12 flex-1 items-center justify-center rounded-xl bg-bg-elevated px-3 active:bg-bg-hover">
              <Text className="font-semibold text-text-primary">
                {working === r.episodeId ? "Saving…" : "Undo watch"}
              </Text>
            </Pressable>
          </View>
        </View>
      ))}
      {!!error && <Text accessibilityRole="alert" className="mt-3 text-sm text-warning">{error}</Text>}
      <Text className="mt-3 text-xs text-text-muted">Episode listing from TVMaze</Text>
    </View>
  );
}

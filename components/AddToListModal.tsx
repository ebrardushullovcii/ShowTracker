import { selectionFeedback } from "@/lib/feedback";
import { selectionKeys } from "@/lib/selection-keys";
import { Field, FieldGroup } from "@/components/Field";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Ionicons } from "@expo/vector-icons";
import { BrandLoader } from "@/components/BrandLoader";
import type { NormalizedShow } from "@/lib/api/types";

interface AddToListModalProps {
  visible: boolean;
  onClose: () => void;
  onDismiss?: () => void;
  show: NormalizedShow | null;
}

export function AddToListModal({ visible, onClose, onDismiss, show }: AddToListModalProps) {
  const [isAdding, setIsAdding] = useState<Id<"customLists"> | null>(null);
  const [isRemoving, setIsRemoving] = useState<Id<"customLists"> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const createList = useMutation(api.lists.createList);
  const busy = !!isAdding || !!isRemoving || saving;
  const userLists = useQuery(api.lists.getUserLists, visible ? {} : "skip");
  const showConvexId = useQuery(
    api.shows.getShowIdByExternal,
    visible && show
      ? {
          mediaType: show.mediaType,
          tmdbId: show.tmdbId,
          anilistId: show.anilistId,
          malId: show.malId,
          tvmazeId: show.tvmazeId,
        }
      : "skip"
  );
  const showLists = useQuery(api.lists.getShowLists, showConvexId ? { showId: showConvexId } : "skip");

  const upsertShow = useMutation(api.shows.upsertShow);
  const addToList = useMutation(api.lists.addShowToList);
  const removeFromList = useMutation(api.lists.removeShowFromList);

  const listsContainingShow = new Set<Id<"customLists">>(showLists?.map((l) => l.id) ?? []);

  const handleToggleList = async (listId?: Id<"customLists">) => {
    if (!show || busy || (!listId && !name.trim())) return;
    let created = false;

    setError(null);
    const isInList = listId && listsContainingShow.has(listId);

    try {
      if (isInList && listId) {
        if (!showConvexId) {
          setError("Show is not in your lists yet.");
          return;
        }
        setIsRemoving(listId);
        await removeFromList({ listId, showId: showConvexId });
      } else {
        if (listId) setIsAdding(listId);
        else setSaving(true);
        // First ensure show exists in database
        const showPayload = {
          tmdbId: show.tmdbId,
          anilistId: show.anilistId,
          malId: show.malId,
          tvmazeId: show.tvmazeId,
          imdbId: show.imdbId,
          mediaType: show.mediaType,
          title: show.title,
          overview: show.overview,
          posterUrl: show.posterUrl,
          backdropUrl: show.backdropUrl,
          genres: show.genres,
          status: show.status,
          totalEpisodes: show.totalEpisodes,
          totalSeasons: show.totalSeasons,
          episodeRuntime: show.episodeRuntime,
          rating: show.rating,
          firstAired: show.firstAired,
          anilistFormat: show.anilistFormat,
          animeSeason: show.animeSeason,
          animeSeasonYear: show.animeSeasonYear,
          rootAnilistId: show.rootAnilistId,
          relatedAnilistIds: show.relatedAnilistIds,
          lastRelationSyncAt: show.lastRelationSyncAt,
          lastUpdated: Date.now(),
        };
        const showId = showConvexId ?? (await upsertShow(showPayload));
        if (!listId) {
          ({ listId } = await createList({ name: name.trim() }));
          created = true;
          setCreating(false);
          setName("");
        }
        await addToList({ listId, showId });
      }
      selectionFeedback();
    } catch (err) {
      console.error("Failed to toggle list membership:", err);
      setError(
        created
          ? "List created. Tap its name to retry adding this title."
          : isInList
            ? "Failed to remove from list"
            : "Failed to add to list"
      );
    } finally {
      setSaving(false);
      setIsAdding(null);
      setIsRemoving(null);
    }
  };

  const isLoading =
    userLists === undefined || showConvexId === undefined || (!!showConvexId && showLists === undefined);
  const newList = creating || userLists?.length === 0;

  return (
    <Sheet
      visible={visible}
      dismissible={!busy}
      avoidKeyboard
      onClose={onClose}
      label="Add to list"
      onDismiss={() => {
        setError(null);
        onDismiss?.();
      }}
    >
      <SheetHeader
        title="Add to list"
        detail={show?.title}
        detailPlacement="stacked"
        onClose={onClose}
        closeLabel="Close add to list"
      />

      {/* Content */}
      <SheetScrollView className="shrink" showsVerticalScrollIndicator={false}>
        <View className="gap-2 p-dialog-gutter">
          {isLoading ? (
            <View className="items-center py-8">
              <BrandLoader compact />
              <Text className="mt-2 text-sm text-text-secondary">Loading your lists...</Text>
            </View>
          ) : (
            <>
              {newList ? (
                <View className="mb-2 gap-3">
                  <FieldGroup>
                    <Field
                      label="List name"
                      placeholder="Weekend watchlist"
                      maxLength={100}
                      editable={!busy}
                      autoFocus={creating}
                      value={name}
                      onChangeText={setName}
                      returnKeyType="done"
                      onSubmitEditing={() => void handleToggleList()}
                    />
                  </FieldGroup>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy || !name.trim()}
                    onPress={() => void handleToggleList()}
                    className={`min-h-12 items-center justify-center rounded-full active:opacity-80 ${name.trim() ? "bg-primary" : "bg-bg-elevated"}`}
                  >
                    {saving ? (
                      <BrandLoader micro />
                    ) : (
                      <Text
                        className={
                          name.trim()
                            ? "text-base font-semibold text-white"
                            : "text-base font-semibold text-zinc-400"
                        }
                      >
                        Create list and add
                      </Text>
                    )}
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  onPress={() => setCreating(true)}
                  disabled={busy}
                  accessibilityRole="button"
                  className="min-h-12 flex-row items-center gap-2 px-2 active:opacity-70"
                >
                  <Ionicons name="add-circle-outline" size={24} color="#f87171" />
                  <Text className="text-base font-semibold text-red-400">New list</Text>
                </Pressable>
              )}
              <View className="overflow-hidden rounded-[20px] bg-bg-elevated">
                {userLists?.map((list, index) => {
                  const checked = listsContainingShow.has(list.id);
                  const pending = isAdding === list.id || isRemoving === list.id;
                  return (
                    <Pressable
                      key={list.id}
                      accessibilityRole="checkbox"
                      {...selectionKeys}
                      aria-checked={checked}
                      accessibilityState={{ checked, busy: pending, disabled: busy }}
                      accessibilityLabel={list.name}
                      onPress={() => void handleToggleList(list.id)}
                      disabled={busy}
                      className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/10 ${index ? "border-t border-white/10" : ""}`}
                    >
                      <Text className="flex-1 text-base font-semibold text-text-primary">{list.name}</Text>
                      <Text className="text-sm text-text-secondary">{list.itemCount}</Text>
                      {pending ? (
                        <BrandLoader micro />
                      ) : (
                        <Ionicons
                          name={checked ? "checkmark-circle" : "ellipse-outline"}
                          size={25}
                          color={checked ? "#34d399" : "#a1a1aa"}
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}

          {error && (
            <View className="mt-2 rounded-xl bg-primary/10 p-3">
              <Text className="text-sm text-primary">{error}</Text>
            </View>
          )}
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

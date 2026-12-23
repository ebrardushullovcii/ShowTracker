import { selectionFeedback } from "@/lib/feedback";
import { selectionKeys } from "@/lib/selection-keys";
import { Field, FieldGroup } from "@/components/Field";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Ionicons } from "@expo/vector-icons";
import { BrandLoader } from "@/components/BrandLoader";
import { showNotice } from "@/components/Notice";
import type { NormalizedShow } from "@/lib/api/types";

interface AddToListModalProps {
  visible: boolean;
  onClose: () => void;
  onDismiss?: () => void;
  show: NormalizedShow | null;
}

export function AddToListModal({ visible, onClose, onDismiss, show }: AddToListModalProps) {
  // What they have just tapped, until the server has it too.
  const [tapped, setTapped] = useState<ReadonlyMap<Id<"customLists">, { on: boolean; turn: number }>>(new Map());
  const turns = useRef(0);
  const saves = useRef<Promise<void>>(Promise.resolve());
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const createList = useMutation(api.lists.createList);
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
  const isOn = (listId: Id<"customLists">) => tapped.get(listId)?.on ?? listsContainingShow.has(listId);

  /** A title nobody has tracked yet has to be stored before it can go on a list. */
  const storedId = async (title: NormalizedShow) =>
    showConvexId ??
    (await upsertShow({
      tmdbId: title.tmdbId,
      anilistId: title.anilistId,
      malId: title.malId,
      tvmazeId: title.tvmazeId,
      imdbId: title.imdbId,
      mediaType: title.mediaType,
      title: title.title,
      overview: title.overview,
      posterUrl: title.posterUrl,
      backdropUrl: title.backdropUrl,
      genres: title.genres,
      status: title.status,
      totalEpisodes: title.totalEpisodes,
      totalSeasons: title.totalSeasons,
      episodeRuntime: title.episodeRuntime,
      rating: title.rating,
      firstAired: title.firstAired,
      anilistFormat: title.anilistFormat,
      animeSeason: title.animeSeason,
      animeSeasonYear: title.animeSeasonYear,
      rootAnilistId: title.rootAnilistId,
      relatedAnilistIds: title.relatedAnilistIds,
      lastRelationSyncAt: title.lastRelationSyncAt,
      lastUpdated: Date.now(),
    }));

  const toggleList = (listId: Id<"customLists">) => {
    if (!show) return;
    const on = !isOn(listId);
    const turn = ++turns.current;
    setError(null);
    selectionFeedback();
    setTapped((current) => new Map(current).set(listId, { on, turn }));
    // One after the other, so the last tap on a list is the one that stays.
    saves.current = saves.current.then(async () => {
      try {
        const showId = await storedId(show);
        if (on) await addToList({ listId, showId });
        else await removeFromList({ listId, showId });
      } catch (err) {
        console.error("Failed to toggle list membership:", err);
        showNotice({ message: on ? "Couldn't add it to that list. Try again." : "Couldn't take it off that list. Try again." });
      } finally {
        setTapped((current) => {
          if (current.get(listId)?.turn !== turn) return current;
          const rest = new Map(current);
          rest.delete(listId);
          return rest;
        });
      }
    });
  };

  const createAndAdd = async () => {
    if (!show || saving || !name.trim()) return;
    let created = false;
    setError(null);
    setSaving(true);
    try {
      const showId = await storedId(show);
      const { listId } = await createList({ name: name.trim() });
      created = true;
      setCreating(false);
      setName("");
      await addToList({ listId, showId });
      selectionFeedback();
    } catch (err) {
      console.error("Failed to create a list:", err);
      setError(created ? "List created. Tap its name to add this title." : "Couldn't create the list. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const isLoading =
    userLists === undefined || showConvexId === undefined || (!!showConvexId && showLists === undefined);
  const newList = creating || userLists?.length === 0;

  return (
    <Sheet
      visible={visible}
      dismissible={!saving}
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
                      editable={!saving}
                      autoFocus={creating}
                      value={name}
                      onChangeText={setName}
                      returnKeyType="done"
                      onSubmitEditing={() => void createAndAdd()}
                    />
                  </FieldGroup>
                  <Pressable
                    accessibilityRole="button"
                    disabled={saving || !name.trim()}
                    onPress={() => void createAndAdd()}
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
                  accessibilityRole="button"
                  className="min-h-12 flex-row items-center gap-2 px-2 active:opacity-70"
                >
                  <Ionicons name="add-circle-outline" size={24} color="#f87171" />
                  <Text className="text-base font-semibold text-red-400">New list</Text>
                </Pressable>
              )}
              <View className="overflow-hidden rounded-[20px] bg-bg-elevated">
                {userLists?.map((list, index) => {
                  const checked = isOn(list.id);
                  const count = list.itemCount + Number(checked) - Number(listsContainingShow.has(list.id));
                  return (
                    <Pressable
                      key={list.id}
                      accessibilityRole="checkbox"
                      {...selectionKeys}
                      aria-checked={checked}
                      accessibilityState={{ checked }}
                      accessibilityLabel={list.name}
                      onPress={() => toggleList(list.id)}
                      className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/10 ${index ? "border-t border-white/10" : ""}`}
                    >
                      <Text className="flex-1 text-base font-semibold text-text-primary">{list.name}</Text>
                      <Text className="text-sm text-text-secondary">{count}</Text>
                      <Ionicons
                        name={checked ? "checkmark-circle" : "ellipse-outline"}
                        size={25}
                        color={checked ? "#34d399" : "#a1a1aa"}
                      />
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

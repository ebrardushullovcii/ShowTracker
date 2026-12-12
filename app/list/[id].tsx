import { ListFields } from "@/components/ListFields";
import { DialogBackdrop } from "@/components/DialogBackdrop";
import { useState, useCallback } from "react";
import { Platform, Image, Modal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, router } from "expo-router";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Ionicons } from "@expo/vector-icons";
import { ShareButton } from "@/components/sharing/ShareButton";
import { ShareModal } from "@/components/sharing/ShareModal";
import { toShareShow, type ShareCollection } from "@/lib/sharing/types";
import {
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
  getPosterGridCellStyle,
  getPosterGridColumnCount,
} from "@/constants/layout";
import { getMainContentWidth } from "@/constants/navigation";
import { ScreenWrapper, PageHeading, pageListProps } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { SearchShowsModal } from "@/components/SearchShowsModal";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { MediaType, NormalizedShow } from "@/lib/api/types";

type ShowItem = {
  id: any;
  externalId: string;
  title: string;
  mediaType: MediaType;
  posterUrl?: string;
  backdropUrl?: string;
  overview?: string;
  rating?: number;
  firstAired?: string;
  genres?: string[];
  episodeRuntime?: number;
};

type ConfirmActionState = { type: "delete-list" } | { type: "remove-show"; showId: string };

function EditableListRow({
  show,
  onMoveUp,
  onMoveDown,
  onRemove,
  index,
  totalCount,
  busy,
}: {
  show: ShowItem;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
  index: number;
  totalCount: number;
  busy: boolean;
}) {
  return (
    <View className="flex-row items-center gap-3 bg-bg-surface px-3 py-2.5">
      <View className="h-[86px] w-[58px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-bg-elevated">
        {show.posterUrl ? (
          <Image
            source={{ uri: toHttpsImageUrl(show.posterUrl) }}
            className="h-full w-full"
            resizeMode="cover"
          />
        ) : (
          <Ionicons name="tv-outline" size={22} color="#a1a1aa" />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-[16px] font-semibold text-text-primary" numberOfLines={2}>
          {show.title}
        </Text>
        <View className="-ml-2 flex-row items-center">
          {(
            [
              ["arrow-up", "Move up", onMoveUp, index === 0],
              ["arrow-down", "Move down", onMoveDown, index === totalCount - 1],
              ["trash-outline", "Remove from list", onRemove, false],
            ] as const
          ).map(([icon, label, onPress, disabled]) => (
            <Pressable
              key={icon}
              accessibilityRole="button"
              accessibilityLabel={label + ", " + show.title}
              disabled={busy || disabled}
              accessibilityState={{ disabled: busy || disabled }}
              onPress={onPress}
              className={`h-12 w-12 items-center justify-center rounded-full active:bg-white/10 ${icon === "trash-outline" ? "ml-auto" : ""}`}
              style={{ opacity: busy || disabled ? 0.3 : 1 }}
            >
              <Ionicons name={icon} size={21} color={icon === "trash-outline" ? "#f87171" : "#e4e4e7"} />
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}

function EditModeHeader({
  editedName,
  setEditedName,
  editedDescription,
  setEditedDescription,
  isSaving,
  onSave,
  onCancel,
}: {
  editedName: string;
  setEditedName: (name: string) => void;
  editedDescription: string;
  setEditedDescription: (desc: string) => void;
  isSaving: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <View className="gap-4">
      <ListFields
        name={editedName}
        setName={setEditedName}
        description={editedDescription}
        setDescription={setEditedDescription}
        busy={isSaving}
      />
      <View className="flex-row gap-3 pt-2">
        <Pressable
          onPress={onSave}
          accessibilityRole="button"
          disabled={isSaving || !editedName.trim()}
          className={`min-h-12 flex-1 items-center justify-center rounded-full py-3 active:opacity-75 ${editedName.trim() ? "bg-primary" : "bg-bg-elevated"}`}
        >
          {isSaving ? (
            <BrandLoader compact onPrimary />
          ) : (
            <Text className="text-base font-semibold text-white">Save changes</Text>
          )}
        </Pressable>
        <Pressable
          onPress={onCancel}
          disabled={isSaving}
          accessibilityRole="button"
          className="min-h-12 flex-1 items-center justify-center rounded-full bg-bg-surface py-3 active:bg-bg-elevated"
        >
          <Text className="text-base font-semibold text-text-primary">Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function ListDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const listId = id ? (Array.isArray(id) ? id[0] : id) : undefined;
  const [isEditing, setIsEditing] = useState(false);
  const [editedName, setEditedName] = useState("");
  const [editedDescription, setEditedDescription] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [localShows, setLocalShows] = useState<ShowItem[]>([]);
  const [editError, setEditError] = useState("");
  const [actionError, setActionError] = useState("");
  const [isSearchModalVisible, setIsSearchModalVisible] = useState(false);
  const [shareCollection, setShareCollection] = useState<ShareCollection | null>(null);
  const [confirmActionState, setConfirmActionState] = useState<ConfirmActionState | null>(null);
  const [isConfirmingAction, setIsConfirmingAction] = useState(false);
  const { width: windowWidth } = useWindowDimensions();

  const list = useQuery(api.lists.getListDetail, listId ? { listId } : "skip");
  const updateList = useMutation(api.lists.updateList);
  const deleteList = useMutation(api.lists.deleteList);
  const reorderItems = useMutation(api.lists.reorderListItems);
  const removeShow = useMutation(api.lists.removeShowFromList);

  const goBackToPreviousPage = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/profile");
  }, []);

  const isWeb = Platform.OS === "web";
  const columns = getPosterGridColumnCount(getMainContentWidth(windowWidth, isWeb, false), isWeb);

  // Initialize local state when entering edit mode
  const startEditing = () => {
    if (list) {
      setEditError("");
      setEditedName(list.name);
      setEditedDescription(list.description || "");
      setLocalShows(list.shows.filter(Boolean) as unknown as ShowItem[]);
      setIsEditing(true);
    }
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setLocalShows([]);
  };

  const saveChanges = async () => {
    if (!list || !listId || isSaving || !editedName.trim()) return;
    setEditError("");

    setIsSaving(true);
    try {
      // Update name/description if changed
      if (editedName !== list.name || editedDescription !== (list.description || "")) {
        await updateList({
          listId,
          name: editedName.trim(),
          description: editedDescription.trim(),
        });
      }

      // Update order if changed
      const newOrderIds = localShows.map((s) => s.id);
      const originalOrderIds = list.shows.filter(Boolean).map((s) => s!.id);
      const orderChanged = JSON.stringify(newOrderIds) !== JSON.stringify(originalOrderIds);

      if (orderChanged) {
        await reorderItems({
          listId,
          showIds: newOrderIds as any,
        });
      }

      setIsEditing(false);
    } catch (err) {
      console.error("Failed to save changes:", err);
      setEditError("Couldn’t save changes. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleMoveUp = useCallback((index: number) => {
    if (index === 0) return;
    setLocalShows((prev) => {
      const newShows = [...prev];
      [newShows[index], newShows[index - 1]] = [newShows[index - 1], newShows[index]];
      return newShows;
    });
  }, []);

  const handleMoveDown = useCallback((index: number) => {
    setLocalShows((prev) => {
      if (index >= prev.length - 1) return prev;
      const newShows = [...prev];
      [newShows[index], newShows[index + 1]] = [newShows[index + 1], newShows[index]];
      return newShows;
    });
  }, []);

  const handleRemove = (showId: string) => {
    setActionError("");
    setConfirmActionState({ type: "remove-show", showId });
  };

  const handleDeleteList = () => {
    setActionError("");
    setConfirmActionState({ type: "delete-list" });
  };

  const handleConfirmAction = async () => {
    if (!confirmActionState || !listId || isConfirmingAction) {
      return;
    }

    setActionError("");
    setIsConfirmingAction(true);
    try {
      if (confirmActionState.type === "remove-show") {
        await removeShow({ listId, showId: confirmActionState.showId as any });
        setLocalShows((prev) => prev.filter((s) => s.id !== confirmActionState.showId));
      } else {
        await deleteList({ listId });
        goBackToPreviousPage();
      }

      setConfirmActionState(null);
    } catch (err) {
      if (confirmActionState.type === "remove-show") {
        console.error("Failed to remove show:", err);
        setActionError("Couldn’t remove the show. Please try again.");
      } else {
        console.error("Failed to delete list:", err);
        setActionError("Couldn’t delete the list. Please try again.");
      }
    } finally {
      setIsConfirmingAction(false);
    }
  };

  const confirmTitle = confirmActionState?.type === "delete-list" ? "Delete list?" : "Remove show?";
  const confirmMessage =
    confirmActionState?.type === "delete-list"
      ? `Are you sure you want to delete "${list?.name}"? This action cannot be undone.`
      : "Are you sure you want to remove this show from the list?";
  const confirmButtonLabel = confirmActionState?.type === "delete-list" ? "Delete" : "Remove";

  const shows = list && list.shows ? (isEditing ? localShows : (list.shows.filter(Boolean) as ShowItem[])) : [];

  const renderHeader = () => {
    if (!list) return null;
    return (
      <View className="gap-3 pb-4">
        <PageHeading />
        {isEditing ? (
          // Edit Mode Header
          <EditModeHeader
            editedName={editedName}
            setEditedName={setEditedName}
            editedDescription={editedDescription}
            setEditedDescription={setEditedDescription}
            isSaving={isSaving}
            onSave={saveChanges}
            onCancel={cancelEditing}
          />
        ) : (
          // View Mode Header
          <>
            {list.description ? (
              <Text className="text-base leading-6 text-text-secondary">{list.description}</Text>
            ) : null}
            <View className="flex-row flex-wrap items-center gap-2">
              {shows.length ? (
                <Pressable
                  onPress={() => setIsSearchModalVisible(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Add shows to list"
                  className="min-h-12 flex-row items-center justify-center gap-1 rounded-full bg-primary px-5 active:opacity-75"
                >
                  <Ionicons name="add" size={20} color="#fff" />
                  <Text className="text-[15px] font-semibold text-white">Add shows</Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={startEditing}
                accessibilityRole="button"
                accessibilityLabel="Edit list"
                className="ml-auto h-12 w-12 items-center justify-center rounded-full bg-bg-surface active:opacity-60"
              >
                <Ionicons name="create-outline" size={20} color="#a1a1aa" />
              </Pressable>
              <Pressable
                onPress={() => {
                  handleDeleteList();
                }}
                accessibilityRole="button"
                accessibilityLabel="Delete list"
                className="h-12 w-12 items-center justify-center rounded-full bg-bg-surface active:opacity-60"
              >
                <Ionicons name="trash-outline" size={20} color="#ef4444" />
              </Pressable>
            </View>
          </>
        )}

        {isEditing && editError ? (
          <Text accessibilityRole="alert" className="text-sm text-red-400">
            {editError}
          </Text>
        ) : null}
      </View>
    );
  };

  const renderEmptyList = () => {
    return (
      <View className="items-center gap-2 rounded-[20px] bg-bg-surface px-6 py-9">
        <Ionicons name="albums-outline" size={30} color="#f87171" />
        <Text className="text-lg font-semibold text-text-primary">No shows yet</Text>
        {!isEditing ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setIsSearchModalVisible(true)}
            className="mt-2 min-h-12 justify-center rounded-full bg-primary px-6 active:opacity-80"
          >
            <Text className="text-base font-semibold text-white">Choose shows</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  if (list === undefined) {
    return (
      <ScreenWrapper>
        <View className="flex-1 items-center justify-center">
          <BrandLoader />
        </View>
      </ScreenWrapper>
    );
  }

  if (list === null) {
    return (
      <ScreenWrapper>
        <View className="flex-1 items-center justify-center">
          <Text className="text-lg text-text-secondary">List not found</Text>
        </View>
      </ScreenWrapper>
    );
  }

  return (
    <ScreenWrapper
      header={{
        title: isEditing ? "Edit list" : list.name,
        backHref: "/profile",
        rightSlot:
          !isEditing && shows.length ? (
            <ShareButton
              label="Share list"
              disabled={!shows.length}
              onPress={() =>
                setShareCollection({
                  title: list.name,
                  context: `Custom list · ${list.name}`,
                  shows: shows.map((item) => toShareShow(item, item.externalId)),
                })
              }
            />
          ) : null,
      }}
    >
      {isEditing ? (
        // Edit Mode - List view with reorder controls
        <FlashList
          {...pageListProps}
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          data={shows}
          keyExtractor={(item) => item.id}
          ItemSeparatorComponent={() => <View className="h-px bg-white/10" />}
          ListHeaderComponent={renderHeader()}
          ListEmptyComponent={renderEmptyList}
          renderItem={({ item, index }) => (
            <View
              className={`overflow-hidden ${index === 0 ? "rounded-t-[20px]" : ""} ${index === shows.length - 1 ? "rounded-b-[20px]" : ""}`}
            >
              <EditableListRow
                show={item as ShowItem}
                busy={isSaving || isConfirmingAction}
                onMoveUp={() => handleMoveUp(index)}
                onMoveDown={() => handleMoveDown(index)}
                onRemove={() => handleRemove(item.id)}
                index={index}
                totalCount={shows.length}
              />
            </View>
          )}
          contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        />
      ) : (
        // View Mode - Grid
        <FlashList
          {...pageListProps}
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          data={shows}
          key={columns}
          numColumns={columns}
          keyExtractor={(item) => item.id}
          ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
          ListHeaderComponent={renderHeader()}
          ListEmptyComponent={renderEmptyList}
          renderItem={({ item, index }) => {
            const show: NormalizedShow = {
              id: item.externalId,
              tmdbId: item.externalId.startsWith("tmdb:") ? Number(item.externalId.split(":")[2]) : undefined,
              anilistId: item.externalId.startsWith("anilist:")
                ? Number(item.externalId.split(":")[2])
                : undefined,
              title: item.title,
              mediaType: item.mediaType,
              posterUrl: item.posterUrl,
              backdropUrl: item.backdropUrl,
              overview: item.overview,
              rating: item.rating,
              firstAired: item.firstAired,
            };
            return (
              <View style={getPosterGridCellStyle(index, columns)}>
                <MediaPosterCard
                  show={show}
                  routeId={item.externalId}
                  className="w-full"
                  posterClassName="aspect-[2/3]"
                />
              </View>
            );
          }}
          contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        />
      )}

      <Modal
        visible={!!confirmActionState}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!isConfirmingAction) {
            setConfirmActionState(null);
          }
        }}
      >
        <DialogBackdrop>
          <Pressable
            className="absolute inset-0"
            disabled={isConfirmingAction}
            onPress={() => {
              if (!isConfirmingAction) {
                setConfirmActionState(null);
              }
            }}
          />

          <View className="dialog-panel max-w-confirmation">
            <View className="items-center p-dialog-gutter">
              <View className="mb-4 h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                <Ionicons name="trash-outline" size={32} color="#ef4444" />
              </View>

              <Text className="text-xl font-black text-text-primary">{confirmTitle}</Text>
              <Text className="mt-2 text-center text-sm text-text-secondary">{confirmMessage}</Text>
              {actionError ? (
                <Text accessibilityRole="alert" className="mt-2 text-sm text-red-400">
                  {actionError}
                </Text>
              ) : null}

              <View className="mt-6 w-full flex-row gap-3">
                <Pressable
                  onPress={() => setConfirmActionState(null)}
                  disabled={isConfirmingAction}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel destructive action"
                  className="flex-1 items-center justify-center rounded-full bg-bg-elevated py-3.5"
                >
                  <Text className="text-[15px] font-semibold text-text-primary">Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    void handleConfirmAction();
                  }}
                  disabled={isConfirmingAction}
                  accessibilityRole="button"
                  accessibilityLabel={
                    confirmActionState?.type === "delete-list" ? "Confirm delete list" : "Confirm remove show"
                  }
                  className={`flex-1 items-center justify-center rounded-full bg-primary py-3.5 ${
                    isConfirmingAction ? "opacity-60" : "opacity-100"
                  }`}
                >
                  {isConfirmingAction ? (
                    <BrandLoader compact onPrimary />
                  ) : (
                    <Text className="text-[15px] font-bold text-white">{confirmButtonLabel}</Text>
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        </DialogBackdrop>
      </Modal>

      {/* Search Shows Modal */}
      {listId && (
        <SearchShowsModal
          visible={isSearchModalVisible}
          onClose={() => setIsSearchModalVisible(false)}
          listId={listId}
          existingShowIds={shows.map((s) => s.id)}
        />
      )}
      <ShareModal collection={shareCollection} onClose={() => setShareCollection(null)} />
    </ScreenWrapper>
  );
}

export default ListDetailScreen;

import { SearchInput } from "./SearchInput";
import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import {
  Image,
  Pressable,
  Text,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Ionicons } from "@expo/vector-icons";
import { BrandLoader } from "@/components/BrandLoader";
import { selectionFeedback } from "@/lib/feedback";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { toHttpsImageUrl } from "@/lib/image-url";

interface SearchShowsModalProps {
  visible: boolean;
  onClose: () => void;
  listId: string;
  existingShowIds: string[];
}

interface WatchlistShow {
  id: string;
  title: string;
  mediaType: "tv" | "anime" | "movie";
  posterUrl: string | null;
  status: string;
}

const ITEMS_PER_PAGE = 40;

function ShowItemRow({
  show,
  isAlreadyInList,
  first, last,
  onPress,
}: {
  show: WatchlistShow;
  isAlreadyInList: boolean;
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={isAlreadyInList}
      accessibilityRole="button"
      accessibilityLabel={
        isAlreadyInList
          ? `${show.title} already in list`
          : `Add ${show.title} to list`
      }
      className={`flex-row items-center gap-3 bg-bg-elevated px-4 py-3 ${first ? "rounded-t-[20px]" : "border-t border-white/10"} ${last ? "rounded-b-[20px]" : ""}`}
      style={({ pressed }) => ({
        opacity: pressed || isAlreadyInList ? 0.7 : 1,
      })}
    >
      {/* Poster */}
      <View className="h-16 w-12 overflow-hidden rounded-lg bg-bg-elevated shrink-0">
        {show.posterUrl ? (
          <Image
            source={{ uri: toHttpsImageUrl(show.posterUrl) }}
            className="h-full w-full"
            resizeMode="cover"
          />
        ) : (
          <View className="h-full w-full items-center justify-center">
            <Ionicons name="tv-outline" size={20} color="#52525b" />
          </View>
        )}
      </View>

      {/* Info */}
      <View className="flex-1 min-w-0">
        <Text
          className={`text-[15px] font-semibold ${
            isAlreadyInList ? "text-success" : "text-text-primary"
          }`}
          numberOfLines={1}
        >
          {show.title}
        </Text>
        <Text className="mt-0.5 text-[13px] text-text-secondary">
          {show.mediaType === "tv" ? "TV Show" : show.mediaType === "anime" ? "Anime" : "Movie"}
          {" · "}
          {show.status.replace(/_/g, " ").replace(/\b\w/g, (l: string) => l.toUpperCase())}
        </Text>
      </View>

      {/* Status */}
      {isAlreadyInList ? (
        <View className="h-6 w-6 items-center justify-center rounded-full bg-success">
          <Ionicons name="checkmark" size={14} color="#fff" />
        </View>
      ) : (
        <Ionicons name="add-circle-outline" size={24} color="#a1a1aa" />
      )}
    </Pressable>
  );
}

export function SearchShowsModal({ visible, onClose, listId, existingShowIds }: SearchShowsModalProps) {
  const [query, setQuery] = useState("");
  // Tapped here: on the list from then on, and saved behind it.
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [addError, setAddError] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(ITEMS_PER_PAGE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const isMomentumLatchRef = useRef(false);
  const debouncedQuery = useDebouncedValue(query, 350);

  const watchlist = useQuery(api.shows.getUserWatchlistShows, visible ? {} : "skip");
  const addToList = useMutation(api.lists.addShowToList);

  const existingShowIdsSet = useMemo(() => new Set(existingShowIds), [existingShowIds]);

  // Sort watchlist alphabetically and filter by search query
  const filteredShows = useMemo(() => {
    if (!watchlist) return [];
    
    // Sort alphabetically by title
    const sorted = [...watchlist].sort((a, b) => 
      a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
    );
    
    if (!debouncedQuery.trim()) return sorted;
    
    const normalizedQuery = debouncedQuery.toLowerCase().trim();
    return sorted.filter((show) =>
      show.title.toLowerCase().includes(normalizedQuery)
    );
  }, [watchlist, debouncedQuery]);

  // Paginated shows
  const paginatedShows = useMemo(() => {
    return filteredShows.slice(0, visibleCount);
  }, [filteredShows, visibleCount]);

  const hasMore = paginatedShows.length < filteredShows.length;
  const isLoading = watchlist === undefined;

  useEffect(() => {
    if (visible === false) {
      setQuery("");
      setAddError(null);
      setAdded(new Set());
      setVisibleCount(ITEMS_PER_PAGE);
      setIsLoadingMore(false);
      isMomentumLatchRef.current = false;
      return;
    }

    setVisibleCount(ITEMS_PER_PAGE);
    setIsLoadingMore(false);
    isMomentumLatchRef.current = false;
  }, [debouncedQuery, visible]);

  const handleAddShow = useCallback(async (show: WatchlistShow) => {
    setAddError(null);
    setAdded((current) => new Set(current).add(show.id));
    selectionFeedback();

    try {
      await addToList({ listId: listId as any, showId: show.id as any });
    } catch (err) {
      console.error("Failed to add show to list:", err);
      setAdded((current) => new Set([...current].filter((id) => id !== show.id)));
      setAddError(`Couldn't add ${show.title}. Try again.`);
    }
  }, [listId, addToList]);

  const handleLoadMore = useCallback(() => {
    if (!hasMore || isLoading || isLoadingMore || isMomentumLatchRef.current) {
      return;
    }

    isMomentumLatchRef.current = true;
    setIsLoadingMore(true);
    setVisibleCount((prev) => Math.min(prev + ITEMS_PER_PAGE, filteredShows.length));
  }, [filteredShows.length, hasMore, isLoading, isLoadingMore]);

  useEffect(() => {
    if (!isLoadingMore) {
      return;
    }

    setIsLoadingMore(false);
  }, [isLoadingMore, paginatedShows.length]);

  const handleMomentumScrollBegin = useCallback(() => {
    isMomentumLatchRef.current = false;
  }, []);

  const handleClose = () => {
    setQuery("");
    setVisibleCount(ITEMS_PER_PAGE);
    setIsLoadingMore(false);
    setAddError(null);
    setAdded(new Set());
    isMomentumLatchRef.current = false;
    onClose();
  };

  const renderItem = useCallback(({ item, index }: { item: WatchlistShow; index: number }) => {
    const isAlreadyInList = existingShowIdsSet.has(item.id) || added.has(item.id);

    return (
      <ShowItemRow
        show={item}
        first={index === 0}
        last={index === paginatedShows.length - 1}
        isAlreadyInList={isAlreadyInList}
        onPress={() => handleAddShow(item)}
      />
    );
  }, [added, existingShowIdsSet, handleAddShow, paginatedShows.length]);

  const renderFooter = () => {
    if (!hasMore && !isLoadingMore) return null;
    return (
      <View className="items-center justify-center py-4">
        {isLoadingMore ? (
          <BrandLoader compact />
        ) : hasMore ? (
          <Text className="text-xs font-medium text-text-secondary">
            Scroll for more ({filteredShows.length - paginatedShows.length} remaining)
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet visible={visible} onClose={handleClose} label="Add shows" size="tall" avoidKeyboard>
      <SheetHeader
        title="Add shows"
        detail={
          isLoading
            ? undefined
            : debouncedQuery.trim()
              ? `${filteredShows.length} result${filteredShows.length === 1 ? "" : "s"}`
              : `${filteredShows.length} in your watchlist`
        }
        onClose={handleClose}
        closeLabel="Close show picker"
      >
        <SearchInput className="!bg-[rgba(39,39,42,0.88)]" value={query} onChangeText={setQuery} placeholder="Search your watchlist…" />

        {addError && (
          <View className="rounded-xl bg-primary/10 p-3">
            <Text className="text-sm text-primary">{addError}</Text>
          </View>
        )}
      </SheetHeader>

      {/* Results */}
      <View className="flex-1">
        {isLoading ? (
          <View className="flex-1 items-center justify-center px-dialog-gutter">
            <BrandLoader />
            <Text className="mt-3 text-sm text-text-secondary">Loading your watchlist...</Text>
          </View>
        ) : watchlist?.length === 0 ? (
          <View className="flex-1 items-center justify-center px-dialog-gutter">
            <Text className="text-4xl mb-3">📺</Text>
            <Text className="text-base font-semibold text-text-primary">Your watchlist is empty</Text>
            <Text className="mt-1 text-sm text-text-secondary text-center">
              Add shows to your watchlist first, then you can add them to lists
            </Text>
          </View>
        ) : filteredShows.length === 0 ? (
          <View className="flex-1 items-center justify-center px-dialog-gutter">
            <Text className="text-4xl mb-3">😕</Text>
            <Text className="text-base font-semibold text-text-primary">No matches found</Text>
            <Text className="mt-1 text-sm text-text-secondary text-center">
              Try different keywords
            </Text>
          </View>
        ) : (
          <FlashList
            data={paginatedShows}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            keyboardShouldPersistTaps="handled"
            ListFooterComponent={renderFooter}
            onEndReached={handleLoadMore}
            onEndReachedThreshold={0.35}
            onMomentumScrollBegin={handleMomentumScrollBegin}
            renderScrollComponent={SheetScrollView}
            contentContainerStyle={{ padding: 16 }}
            showsVerticalScrollIndicator={false}
          />
        )}
      </View>

      {/* Footer */}
      <View className="border-t border-border-default p-4">
        <Pressable
          onPress={handleClose}
          className="min-h-12 items-center justify-center rounded-full bg-bg-elevated py-3"
        >
          <Text className="font-semibold text-text-primary">Done</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}

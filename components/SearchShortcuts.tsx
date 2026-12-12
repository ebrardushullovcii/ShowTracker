import { Ionicons } from "@expo/vector-icons";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useRecentSearches } from "@/hooks/use-recent-searches";

const suggestions = ["The Last of Us", "Frieren", "Oppenheimer"];

export function SearchShortcuts({ onSearch }: { onSearch: (term: string) => void }) {
  const { recent, remove, clear } = useRecentSearches();
  const hasRecents = recent.length > 0;
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      showsVerticalScrollIndicator={false}
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ paddingBottom: 32 }}
    >
      <View className="w-full max-w-[660px]">
        <View className="mb-1 flex-row items-center justify-between">
          <Text accessibilityRole="header" className="flex-1 text-lg font-title text-white">
            {hasRecents ? "Recent searches" : "Try a search"}
          </Text>
          {hasRecents ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear recent searches"
              className="min-h-12 justify-center px-2 active:opacity-60"
              onPress={clear}
            >
              <Text className="text-[15px] font-label text-red-400">Clear</Text>
            </Pressable>
          ) : null}
        </View>
        <View className="overflow-hidden rounded-[20px] bg-bg-surface">
          {(hasRecents ? recent : suggestions).map((term, index) => (
            <View key={term} className={`flex-row ${index ? "border-t border-white/10" : ""}`}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={"Search for " + term}
                onPress={() => onSearch(term)}
                className="min-h-[54px] flex-1 flex-row items-center gap-3 px-4 py-2 hover:bg-white/5 active:bg-white/10"
              >
                <Ionicons name={hasRecents ? "time-outline" : "search-outline"} size={19} color="#a1a1aa" />
                <Text numberOfLines={2} className="flex-1 text-[16px] text-zinc-200">{term}</Text>
                {!hasRecents ? (
                  <Ionicons name="arrow-up-outline" size={17} color="#a1a1aa" style={{ transform: [{ rotate: "-45deg" }] }} />
                ) : null}
              </Pressable>
              {hasRecents ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${term} from recent searches`}
                  onPress={() => remove(term)}
                  className="w-[52px] items-center justify-center hover:bg-white/5 active:bg-white/10"
                >
                  <Ionicons name="close" size={18} color="#a1a1aa" />
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

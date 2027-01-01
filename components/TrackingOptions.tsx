import { Ionicons } from "@expo/vector-icons";
import { useRef, useState } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import { DisclosureChevron } from "@/components/DisclosureChevron";
import { SheetScrollView } from "@/components/Sheet";
import type { UserTrackingStatus } from "@/lib/filters/tracking-filters";
import { selectionKeys } from "@/lib/selection-keys";
import {
  MAX_WATCHING_WITH_NAMES,
  MAX_WATCHING_WITH_NAME_LENGTH,
  normalizeWatchingWithNames,
} from "@/lib/watching-with-others";

const icons = {
  watching: "play-circle-outline",
  plan_to_watch: "bookmark-outline",
  paused: "pause-circle-outline",
  dropped: "stop-circle-outline",
  completed: "checkmark-done-circle-outline",
} as const;

type Props = {
  options: { value: UserTrackingStatus; label: string; description: string }[];
  current: UserTrackingStatus | null;
  inLibrary: boolean;
  shared: boolean;
  names?: string[];
  hasProgress: boolean;
  movie: boolean;
  /** Start a rewatch on Home, or stop the one that is there. */
  rewatch?: { running: boolean; detail: string; busy: boolean; onPress: () => void };
  onSelect: (status: UserTrackingStatus) => void;
  onShareWatch: (names: string[]) => void;
  onRemove: () => void;
};

function WatchTogether({
  shared, names, hasProgress, onSelect, onShareWatch,
}: Pick<Props, "shared" | "names" | "hasProgress" | "onSelect" | "onShareWatch">) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(names ?? []);
  const [name, setName] = useState("");
  const input = useRef<TextInput>(null);
  const full = draft.length >= MAX_WATCHING_WITH_NAMES;
  const withPending = normalizeWatchingWithNames([...draft, name]);
  const canAdd = withPending.length > draft.length;
  const add = () => {
    if (!canAdd) return;
    setDraft(withPending);
    setName("");
    if (withPending.length < MAX_WATCHING_WITH_NAMES) input.current?.focus();
    else Keyboard.dismiss();
  };

  return (
    <View className="overflow-hidden rounded-[20px] bg-[#282136]">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Watching with others"
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/5"
      >
        <Ionicons name="people" color="#cfbaff" size={21} />
        <View className="flex-1">
          <Text className="text-base font-title text-white">Watching with others</Text>
          {shared && !expanded ? (
            <Text className="mt-0.5 text-sm text-[#cfbaff]">{names?.join(", ") || "Shared watch"}</Text>
          ) : null}
        </View>
        {shared ? <Ionicons name="checkmark" size={20} color="#cfbaff" /> : null}
        <DisclosureChevron expanded={expanded} />
      </Pressable>
      {expanded ? (
        <View className="gap-3 px-3 pb-3">
          <Text className="px-1 text-sm text-zinc-300">
            Group this show on Home. Add up to {MAX_WATCHING_WITH_NAMES} names if you like.
          </Text>
          {draft.length ? (
            <View className="flex-row flex-wrap gap-2">
              {draft.map((person) => (
                <Pressable
                  key={person}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${person}`}
                  onPress={() => setDraft((items) => items.filter((item) => item !== person))}
                  className="min-h-11 max-w-full flex-row items-center gap-2 rounded-full bg-white/10 pl-3 pr-2 active:opacity-60"
                >
                  <Text className="shrink text-[15px] font-label text-white">{person}</Text>
                  <Ionicons name="close-circle" size={19} color="#cfbaff" />
                </Pressable>
              ))}
            </View>
          ) : null}
          {!full ? (
            <View className="min-h-12 flex-row items-center rounded-2xl bg-black/25 pl-3">
              <TextInput
                ref={input}
                value={name}
                onChangeText={setName}
                onSubmitEditing={add}
                submitBehavior="submit"
                blurOnSubmit={false}
                placeholder="Add a name"
                maxLength={MAX_WATCHING_WITH_NAME_LENGTH}
                accessibilityLabel="Name of person you are watching with"
                returnKeyType="done"
                keyboardAppearance="dark"
                selectionColor="#cfbaff"
                placeholderTextColor="#b9b4c5"
                underlineColorAndroid="transparent"
                autoCorrect={false}
                autoCapitalize="words"
                className="min-h-12 min-w-0 flex-1 p-0 text-[16px] text-white"
              />
              <Pressable
                disabled={!canAdd}
                onPress={add}
                accessibilityRole="button"
                accessibilityLabel="Add person"
                className="h-12 w-12 items-center justify-center active:opacity-60"
              >
                <Ionicons name="add-circle" size={27} color={canAdd ? "#cfbaff" : "#767081"} />
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save watching with others status"
            onPress={() => onShareWatch(withPending)}
            className="min-h-12 items-center justify-center rounded-2xl bg-[#cfbaff] px-3 py-2 active:opacity-75"
          >
            <Text className="text-[16px] font-title text-[#241833]">{shared ? "Save people" : "Watch together"}</Text>
          </Pressable>
          {shared ? (
            <Pressable
              onPress={() => onSelect("watching")}
              accessibilityRole="button"
              className="min-h-11 items-center justify-center active:opacity-60"
            >
              <Text className="text-center text-[15px] font-label text-white">
                {hasProgress ? "Move to regular Watching" : "Move to Haven’t started"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function TrackingOptions(props: Props) {
  const { options, current, inLibrary, movie, shared, rewatch, onSelect, onRemove } = props;
  return (
    <SheetScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      className="shrink"
      contentContainerClassName="gap-3 px-dialog-gutter pb-dialog-gutter pt-1"
    >
      {!movie ? <WatchTogether {...props} /> : null}
      {rewatch ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: rewatch.busy, busy: rewatch.busy }}
          disabled={rewatch.busy}
          onPress={rewatch.onPress}
          className={`min-h-14 flex-row items-center gap-3 rounded-[20px] bg-[#1c203a] px-4 py-3 active:opacity-75 ${rewatch.busy ? "opacity-50" : ""}`}
        >
          <Ionicons name={rewatch.running ? "stop-circle-outline" : "repeat"} size={22} color="#a5b4fc" />
          <View className="flex-1">
            <Text className="text-base font-title text-white">{rewatch.running ? "Stop rewatching" : "Rewatch from the start"}</Text>
            <Text className="mt-0.5 text-sm text-[#c7d2fe]">{rewatch.detail}</Text>
          </View>
        </Pressable>
      ) : null}
      <View className="overflow-hidden rounded-[20px] bg-bg-elevated">
        {options.map(({ label, value, description }, index) => {
          const active = current === value && !(shared && value === "watching");
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              {...selectionKeys}
              aria-checked={active}
              accessibilityState={{ checked: active }}
              accessibilityLabel={label}
              accessibilityHint={description}
              onPress={() => onSelect(value)}
              className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/10 hover:bg-white/5 ${index ? "border-t border-white/10" : ""}`}
            >
              <Ionicons name={icons[value]} size={22} color={active ? "#ff6969" : "#b7b7bf"} />
              <Text className="flex-1 text-base font-label text-white">{label}</Text>
              {active ? <Ionicons name="checkmark" size={22} color="#ff6969" /> : null}
            </Pressable>
          );
        })}
      </View>
      {inLibrary ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Remove from Library"
          onPress={onRemove}
          className="min-h-12 flex-row items-center justify-center gap-2 rounded-2xl active:bg-white/5"
        >
          <Ionicons name="trash-outline" size={18} color="#f87171" />
          <Text className="text-[15px] font-title text-red-400">Remove from Library</Text>
        </Pressable>
      ) : null}
    </SheetScrollView>
  );
}

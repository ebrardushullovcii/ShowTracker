import { Ionicons } from "@expo/vector-icons";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Pressable, TextInput, View } from "react-native";

export interface SearchInputProps {
  trailing?: ReactNode;
  value: string;
  onChangeText: (text: string) => void;
  inputRef?: RefObject<TextInput | null>;
  onSubmit?: (text: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}

export function SearchInput({
  value,
  onChangeText,
  inputRef,
  onSubmit,
  placeholder = "Search shows, anime, movies…",
  className,
  autoFocus,
  trailing,
}: SearchInputProps) {
  const fallback = useRef<TextInput>(null);
  const input = inputRef ?? fallback;
  const [focused, setFocused] = useState(false);
  return (
    <View
      className={`flex-row items-center rounded-2xl border bg-bg-surface web:lg:min-h-[52px] ${focused ? "border-red-400/80" : "border-white/10"} ${className ?? ""}`}
    >
      <Pressable
        accessible={false}
        focusable={false}
        onPress={() => input.current?.focus()}
        className="h-12 w-11 items-center justify-center"
      >
        <Ionicons name="search" size={20} color={focused ? "#f87171" : "#a1a1aa"} />
      </Pressable>
      <TextInput
        ref={input}
        accessibilityLabel={placeholder.replace(/[…\.]+$/, "")}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit ? (event) => onSubmit(event.nativeEvent.text) : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        keyboardAppearance="dark"
        placeholder={placeholder}
        placeholderTextColor="#a1a1aa"
        selectionColor="#f87171"
        cursorColor="#f87171"
        underlineColorAndroid="transparent"
        className="min-h-12 min-w-0 flex-1 p-0 pr-2 text-[16px] text-text-primary"
        returnKeyType="search"
        autoFocus={autoFocus}
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => {
            onChangeText("");
            input.current?.focus();
          }}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          className="h-12 w-12 items-center justify-center active:opacity-60"
        >
          <Ionicons name="close-circle" size={20} color="#a1a1aa" />
        </Pressable>
      ) : null}
      {trailing}
    </View>
  );
}

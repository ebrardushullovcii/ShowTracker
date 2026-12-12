import { forwardRef, useId, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import {
  InputAccessoryView,
  Keyboard,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

export function FieldGroup({ children }: { children: ReactNode }) {
  return <View className="overflow-hidden rounded-[20px] border border-white/10 bg-[#1e1e23]">{children}</View>;
}

type FieldProps = TextInputProps & {
  label: string;
  divider?: boolean;
  hint?: string;
  onReveal?: () => void;
};

// Keep the same native input mounted as its label, focus and clear affordances change.
export const Field = forwardRef<TextInput, FieldProps>(function Field(
  { label, divider, hint, onReveal, onFocus, onBlur, multiline, editable = true, ...props },
  forwarded
) {
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  const id = useId();
  const accessory = Platform.OS === "ios" && multiline ? id : undefined;
  useImperativeHandle(forwarded, () => input.current!);
  const clearable = !multiline && !onReveal && editable && !!props.value && !!props.onChangeText;

  return (
    <View className={divider ? "border-t border-white/10" : ""}>
      <View className={`flex-row items-center pl-4 ${focused ? "bg-primary/5" : ""}`}>
        <View className="min-w-0 flex-1 py-2.5">
          <Pressable
            accessible={false}
            focusable={false}
            onPress={() => input.current?.focus()}
            className="flex-row items-center justify-between pr-4"
          >
            <Text className={`text-[13px] font-semibold ${focused ? "text-red-400" : "text-zinc-400"}`}>
              {label}
            </Text>
            {hint ? <Text className="text-xs text-text-secondary">{hint}</Text> : null}
          </Pressable>
          <TextInput
            ref={input}
            accessibilityLabel={label}
            multiline={multiline}
            editable={editable}
            inputAccessoryViewID={accessory}
            keyboardAppearance="dark"
            textAlignVertical={multiline ? "top" : "center"}
            placeholderTextColor="#92929e"
            selectionColor="#f87171"
            cursorColor="#f87171"
            underlineColorAndroid="transparent"
            className={`min-w-0 p-0 pt-1 text-[16px] text-text-primary ${multiline ? "min-h-[78px]" : "min-h-7"} ${clearable || onReveal ? "" : "pr-4"}`}
            onFocus={(e) => {
              setFocused(true);
              onFocus?.(e);
            }}
            onBlur={(e) => {
              setFocused(false);
              onBlur?.(e);
            }}
            {...props}
          />
        </View>
        {onReveal || clearable ? (
          <Pressable
            accessibilityRole="button"
            disabled={!editable}
            accessibilityLabel={
              onReveal
                ? (props.secureTextEntry ? "Show " : "Hide ") + label.toLowerCase()
                : "Clear " + label.toLowerCase()
            }
            className="h-12 w-12 items-center justify-center active:opacity-60"
            onPress={
              onReveal ??
              (() => {
                props.onChangeText?.("");
                input.current?.focus();
              })
            }
          >
            <Ionicons
              name={onReveal ? (props.secureTextEntry ? "eye-outline" : "eye-off-outline") : "close-circle"}
              size={19}
              color="#a1a1aa"
            />
          </Pressable>
        ) : null}
      </View>
      {accessory ? (
        <InputAccessoryView nativeID={accessory} backgroundColor="#18181b">
          <View className="items-end border-t border-white/10">
            <Pressable
              onPress={Keyboard.dismiss}
              accessibilityRole="button"
              className="min-h-11 justify-center px-5"
            >
              <Text className="text-base font-bold text-red-400">Done</Text>
            </Pressable>
          </View>
        </InputAccessoryView>
      ) : null}
    </View>
  );
});

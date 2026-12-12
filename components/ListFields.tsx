import { useRef } from "react";
import { type TextInput } from "react-native";
import { Field, FieldGroup } from "./Field";

export function ListFields({
  name,
  description,
  setName,
  setDescription,
  busy,
  autoFocus,
}: {
  name: string;
  description: string;
  setName: (value: string) => void;
  setDescription: (value: string) => void;
  busy: boolean;
  autoFocus?: boolean;
}) {
  const details = useRef<TextInput>(null);
  return (
    <FieldGroup>
      <Field
        label="List name"
        placeholder="Weekend watchlist"
        value={name}
        onChangeText={setName}
        editable={!busy}
        maxLength={100}
        autoFocus={autoFocus}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => details.current?.focus()}
      />
      <Field
        divider
        ref={details}
        label="Description"
        hint="Optional"
        placeholder="What belongs on this list?"
        value={description}
        onChangeText={setDescription}
        editable={!busy}
        multiline
        maxLength={500}
      />
    </FieldGroup>
  );
}

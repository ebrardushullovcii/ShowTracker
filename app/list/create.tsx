import { selectionFeedback } from "@/lib/feedback";
import { ListFields } from "@/components/ListFields";
import { useState } from "react";
import { Platform, Pressable, Text } from "react-native";
import { router } from "expo-router";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { PAGE_SCROLL_CONTENT_STYLE } from "@/constants/layout";
import { ScreenWrapper, PageHeading, PageScrollView } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { PROFILE_HREF } from "@/constants/navigation";

export default function CreateListScreen() {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createList = useMutation(api.lists.createList);

  const handleCreate = async () => {
    if (isCreating) return;
    if (!name.trim()) {
      setError("List name is required");
      return;
    }

    setError(null);
    setIsCreating(true);

    try {
      const result = await createList({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      selectionFeedback();
      router.replace(`/list/${result.listId}`);
    } catch (err) {
      console.error("Failed to create list:", err);
      setError("Failed to create list. Please try again.");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <ScreenWrapper header={{ title: "New list", inline: Platform.OS === "ios", backHref: PROFILE_HREF, className: "mb-5" }}>
      <PageScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "never" : "automatic"}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
      >
        <PageHeading />
        <ListFields
          name={name}
          setName={setName}
          description={description}
          setDescription={setDescription}
          autoFocus
          busy={isCreating}
        />
        {error && (
          <Text accessibilityRole="alert" className="mt-3 text-sm text-red-400">
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Create list"
          onPress={handleCreate}
          disabled={isCreating || !name.trim()}
          className={`mt-5 min-h-[52px] items-center justify-center rounded-full px-5 py-3 active:opacity-80 ${
            isCreating || name.trim() ? "bg-primary" : "bg-bg-elevated"
          }`}
        >
          {isCreating ? (
            <BrandLoader compact onPrimary />
          ) : (
            <Text
              className={
                name.trim() ? "text-base font-title text-white" : "text-base font-title text-text-secondary"
              }
            >
              Create list
            </Text>
          )}
        </Pressable>
      </PageScrollView>
    </ScreenWrapper>
  );
}

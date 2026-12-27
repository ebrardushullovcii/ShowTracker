import { SegmentedControl } from "@/components/SegmentedControl";
import { DialogBackdrop, useDrawerBottomInset } from "@/components/DialogBackdrop";
import { SheetRouteFrame, SheetScrollView } from "@/components/Sheet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useSignOut } from "@/components/SignOutProvider";
import { PAGE_SCROLL_CONTENT_STYLE } from "@/constants/layout";
import { CardTopGlow } from "@/components/CardTopGlow";
import { SheetHeader } from "@/components/SheetHeader";
import { BrandLoader } from "@/components/BrandLoader";
import { WatchlistPushPreference } from "@/components/WatchlistPush";
import { useAuthActions } from "@convex-dev/auth/react";
import { PROFILE_HREF } from "@/constants/navigation";

type AnimeHomeFranchiseMode = "core_only" | "all_relations";
type AnimeCompletionBehavior =
  | "ask_every_time"
  | "auto_open_next"
  | "auto_pause_others_keep_next";
type HomePausedSectionMode = "auto_paused_only" | "all_paused";
type WatchlistAirtimeMode = "same_day" | "after_airtime";

const TRACKING_REPAIR_MAX_BATCHES = 6;
const STATS_REBUILD_TRACKING_MAX_BATCHES = 25;
const ANIME_SETTINGS_UPDATE_TIMEOUT_MS = 12000;

function SettingsRow({
  title,
  caption,
  navigates,
  external,
  danger,
  icon,
  busy,
  disabled,
  onPress,
}: {
  title: string;
  caption?: string;
  navigates?: boolean;
  external?: boolean;
  danger?: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  busy?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={external || navigates ? "link" : "button"}
      disabled={disabled || busy}
      onPress={onPress}
      className="min-h-[60px] flex-row items-center gap-3 px-4 py-3 active:bg-bg-elevated"
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <View className="h-9 w-9 items-center justify-center rounded-xl bg-white/5">
        {busy ? (
          <BrandLoader compact />
        ) : (
          <Ionicons name={icon} size={19} color={danger ? "#f87171" : "#e4e4e7"} />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <Text
          className={
            danger ? "text-base font-title text-red-400" : "text-base font-title text-text-primary"
          }
        >
          {title}
        </Text>
        {caption ? <Text className="text-[13px] text-text-secondary">{caption}</Text> : null}
      </View>
      {navigates || external ? (
        <Ionicons name={external ? "open-outline" : "chevron-forward"} size={18} color="#a1a1aa" />
      ) : null}
    </Pressable>
  );
}

function PreferenceControl({
  title,
  icon,
  options,
  disabled,
}: {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  options: {
    title: string;
    shortLabel: string;
    detail: string;
    selected: boolean;
    onPress: () => void;
  }[];
  disabled?: boolean;
}) {
  const selectedOption = options.find((option) => option.selected) ?? options[0];

  return (
    <View>
      <View className="mb-2 flex-row items-center gap-2">
        <Ionicons name={icon} size={18} color="#a1a1aa" />
        <Text className="flex-1 text-base font-title text-white">{title}</Text>
      </View>
      <SegmentedControl
        options={options.map((o) => ({ value: o.title, label: o.shortLabel }))}
        value={selectedOption.title}
        onValueChange={(value) => options.find((o) => o.title === value)?.onPress()}
        disabled={disabled}
      />
      <Text className="mt-2 text-[14px] leading-5 text-text-secondary">{selectedOption.detail}</Text>
    </View>
  );
}

export default function ProfileSettingsScreen() {
  const drawerBottomInset = useDrawerBottomInset();
  const router = useRouter();
  const { signOut } = useAuthActions();
  const { isAuthenticated } = useConvexAuth();
  const animeHomeSettings = useQuery(api.shows.getUserAnimeHomeSettings);
  const rebuildUserStats = useMutation(api.stats.rebuildUserStats);
  const repairMyShowsTrackingBatch = useMutation(api.shows.repairMyShowsTrackingBatch);
  const setUserAnimeHomeSettings = useMutation(api.shows.setUserAnimeHomeSettings);
  const syncTrackedAnimeRelations = useAction(api.shows.syncTrackedAnimeRelations);
  const requestAccountDeletion = useMutation(api.accountDeletion.request);
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const { isSigningOut, requestSignOut, signOutError } = useSignOut();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [isRefreshingStats, setIsRefreshingStats] = useState(false);
  const [isRepairingTracking, setIsRepairingTracking] = useState(false);
  const [isSavingAnimeSettings, setIsSavingAnimeSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasDraftChanges, setHasDraftChanges] = useState(false);
  const [draftRelationMode, setDraftRelationMode] = useState<AnimeHomeFranchiseMode>("core_only");
  const [draftCompletionBehavior, setDraftCompletionBehavior] =
    useState<AnimeCompletionBehavior>("ask_every_time");
  const [draftPausedSectionMode, setDraftPausedSectionMode] =
    useState<HomePausedSectionMode>("auto_paused_only");
  const [draftAirtimeMode, setDraftAirtimeMode] = useState<WatchlistAirtimeMode>("same_day");
  const animeSettingsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const animeHomeFranchiseMode =
    (animeHomeSettings?.relationMode as AnimeHomeFranchiseMode | undefined) ?? "core_only";

  const closeSignOut = () => {
    if (!isSigningOut) setShowSignOutConfirm(false);
  };

  const deleteAccount = async () => {
    if (deleteConfirmation !== "DELETE" || isDeletingAccount) return;
    setIsDeletingAccount(true);
    setDeleteError(null);
    try {
      await requestAccountDeletion({ confirmation: "DELETE" });
      await signOut();
      router.replace("/login");
    } catch {
      setDeleteError("Could not start account deletion. Please try again.");
      setIsDeletingAccount(false);
    }
  };
  const animeCompletionBehavior =
    (animeHomeSettings?.completionBehavior as AnimeCompletionBehavior | undefined) ?? "ask_every_time";
  const homePausedSectionMode =
    (animeHomeSettings?.pausedSectionMode as HomePausedSectionMode | undefined) ?? "auto_paused_only";
  const watchlistAirtimeMode =
    (animeHomeSettings?.watchlistAirtimeMode as WatchlistAirtimeMode | undefined) ?? "same_day";

  useEffect(() => {
    if (hasDraftChanges) return;
    setDraftRelationMode(animeHomeFranchiseMode);
    setDraftCompletionBehavior(animeCompletionBehavior);
    setDraftPausedSectionMode(homePausedSectionMode);
    setDraftAirtimeMode(watchlistAirtimeMode);
  }, [
    animeCompletionBehavior,
    animeHomeFranchiseMode,
    hasDraftChanges,
    homePausedSectionMode,
    watchlistAirtimeMode,
  ]);

  const close = useCallback(() => {
    if (router.canDismiss()) {
      router.back();
      return;
    }
    router.replace(PROFILE_HREF);
  }, [router]);

  const saveAnimeSettings = useCallback(async () => {
    if (isSavingAnimeSettings) return;
    setIsSavingAnimeSettings(true);
    setError(null);
    setNotice(null);

    let settingsSaved = false;
    try {
      const lastKnownUpdatedAt =
        typeof animeHomeSettings?.updatedAt === "number" ? animeHomeSettings.updatedAt : undefined;
      if (animeSettingsTimeoutRef.current) clearTimeout(animeSettingsTimeoutRef.current);
      await Promise.race([
        setUserAnimeHomeSettings({
          relationMode: draftRelationMode,
          completionBehavior: draftCompletionBehavior,
          pausedSectionMode: draftPausedSectionMode,
          watchlistAirtimeMode: draftAirtimeMode,
          lastKnownUpdatedAt,
        }),
        new Promise<never>((_, reject) => {
          animeSettingsTimeoutRef.current = setTimeout(
            () => reject(new Error("timeout")),
            ANIME_SETTINGS_UPDATE_TIMEOUT_MS
          );
        }),
      ]);
      settingsSaved = true;
      if (draftRelationMode === "all_relations" && animeHomeFranchiseMode !== "all_relations") {
        await syncTrackedAnimeRelations({ force: true });
      }
      setHasDraftChanges(false);
      setNotice("Settings saved.");
    } catch (settingsError) {
      console.error("Failed to update settings", settingsError);
      setError(
        settingsSaved && draftRelationMode === "all_relations"
          ? "Settings saved, but anime relation sync failed. Try again from Settings."
          : "Could not save settings."
      );
    } finally {
      if (animeSettingsTimeoutRef.current) {
        clearTimeout(animeSettingsTimeoutRef.current);
        animeSettingsTimeoutRef.current = null;
      }
      setIsSavingAnimeSettings(false);
    }
  }, [
    animeHomeFranchiseMode,
    animeHomeSettings?.updatedAt,
    draftAirtimeMode,
    draftCompletionBehavior,
    draftPausedSectionMode,
    draftRelationMode,
    isSavingAnimeSettings,
    setUserAnimeHomeSettings,
    syncTrackedAnimeRelations,
  ]);

  const cancelChanges = useCallback(() => {
    setDraftRelationMode(animeHomeFranchiseMode);
    setDraftCompletionBehavior(animeCompletionBehavior);
    setDraftPausedSectionMode(homePausedSectionMode);
    setDraftAirtimeMode(watchlistAirtimeMode);
    setHasDraftChanges(false);
    setError(null);
    setNotice(null);
  }, [animeCompletionBehavior, animeHomeFranchiseMode, homePausedSectionMode, watchlistAirtimeMode]);

  const refreshStats = useCallback(async () => {
    if (!isAuthenticated || isRefreshingStats) return;
    setIsRefreshingStats(true);
    setNotice(null);
    setError(null);
    try {
      let cursor: string | null = null;
      let batches = 0;
      let isDone = false;
      while (!isDone && batches < STATS_REBUILD_TRACKING_MAX_BATCHES) {
        const batch: {
          continueCursor: string | null;
          isDone: boolean;
        } = await repairMyShowsTrackingBatch(cursor ? { continueCursor: cursor } : {});
        cursor = batch.continueCursor;
        isDone = batch.isDone;
        batches += 1;
      }
      if (!isDone) {
        throw new Error("Tracking history repair did not finish before the stats rebuild limit.");
      }
      await rebuildUserStats();
      setNotice("Stats refresh started. Your profile updates in a moment.");
    } catch (statsError) {
      console.error("Failed to refresh stats", statsError);
      setError("Could not refresh stats.");
    } finally {
      setIsRefreshingStats(false);
    }
  }, [isAuthenticated, isRefreshingStats, rebuildUserStats, repairMyShowsTrackingBatch]);

  const refreshShows = useCallback(async () => {
    if (!isAuthenticated || isRepairingTracking) return;
    setIsRepairingTracking(true);
    setNotice(null);
    setError(null);
    try {
      let cursor: string | null = null;
      let scanned = 0;
      let patched = 0;
      let batches = 0;
      let isDone = false;
      while (!isDone && batches < TRACKING_REPAIR_MAX_BATCHES) {
        const batch: {
          scanned: number;
          patched: number;
          continueCursor: string | null;
          isDone: boolean;
        } = await repairMyShowsTrackingBatch(cursor ? { continueCursor: cursor } : {});
        scanned += batch.scanned;
        patched += batch.patched;
        cursor = batch.continueCursor;
        isDone = batch.isDone;
        batches += 1;
      }
      setNotice(
        isDone
          ? `Shows refreshed: ${patched}/${scanned} updated.`
          : `Paused after ${batches} batches. Run refresh again to continue.`
      );
    } catch (repairError) {
      console.error("Failed to refresh shows", repairError);
      setError("Could not refresh shows.");
    } finally {
      setIsRepairingTracking(false);
    }
  }, [isAuthenticated, isRepairingTracking, repairMyShowsTrackingBatch]);

  const animeGroups = useMemo(
    () => [
      {
        title: "Franchise Scope",
        icon: "git-branch-outline" as const,
        options: [
          {
            title: "Core Franchise Titles",
            shortLabel: "Core only",
            detail: "Keep Home focused on the main timeline.",
            selected: draftRelationMode === "core_only",
            onPress: () => {
              setDraftRelationMode("core_only");
              setHasDraftChanges(true);
            },
          },
          {
            title: "All Franchise Titles",
            shortLabel: "All titles",
            detail: "Include side stories and related entries.",
            selected: draftRelationMode === "all_relations",
            onPress: () => {
              setDraftRelationMode("all_relations");
              setHasDraftChanges(true);
            },
          },
        ],
      },
      {
        title: "After Finishing",
        icon: "play-skip-forward-outline" as const,
        options: [
          {
            title: "Ask Every Time",
            shortLabel: "Ask",
            detail: "Prompt before moving to the next season.",
            selected: draftCompletionBehavior === "ask_every_time",
            onPress: () => {
              setDraftCompletionBehavior("ask_every_time");
              setHasDraftChanges(true);
            },
          },
          {
            title: "Open Next Season",
            shortLabel: "Open next",
            detail: "Jump directly to the next main season.",
            selected: draftCompletionBehavior === "auto_open_next",
            onPress: () => {
              setDraftCompletionBehavior("auto_open_next");
              setHasDraftChanges(true);
            },
          },
          {
            title: "Pause Other Franchise Titles",
            shortLabel: "Pause others",
            detail: "Keep the next season active and pause the rest.",
            selected: draftCompletionBehavior === "auto_pause_others_keep_next",
            onPress: () => {
              setDraftCompletionBehavior("auto_pause_others_keep_next");
              setHasDraftChanges(true);
            },
          },
        ],
      },
      {
        title: "Episode Availability",
        icon: "time-outline" as const,
        options: [
          {
            title: "Show Same-Day Episodes",
            shortLabel: "Same day",
            detail: "Show episodes on Home once their calendar day starts.",
            selected: draftAirtimeMode === "same_day",
            onPress: () => {
              setDraftAirtimeMode("same_day");
              setHasDraftChanges(true);
            },
          },
          {
            title: "Wait Until Airtime",
            shortLabel: "After airtime",
            detail: "Hide same-day episodes until the scheduled time passes.",
            selected: draftAirtimeMode === "after_airtime",
            onPress: () => {
              setDraftAirtimeMode("after_airtime");
              setHasDraftChanges(true);
            },
          },
        ],
      },
      {
        title: "Paused Shelf",
        icon: "pause-circle-outline" as const,
        options: [
          {
            title: "Auto-paused Only",
            shortLabel: "Auto only",
            detail: "Show just titles snoozed by inactivity.",
            selected: draftPausedSectionMode === "auto_paused_only",
            onPress: () => {
              setDraftPausedSectionMode("auto_paused_only");
              setHasDraftChanges(true);
            },
          },
          {
            title: "All Paused Shows",
            shortLabel: "All paused",
            detail: "Include manually paused and auto-paused titles.",
            selected: draftPausedSectionMode === "all_paused",
            onPress: () => {
              setDraftPausedSectionMode("all_paused");
              setHasDraftChanges(true);
            },
          },
        ],
      },
    ],
    [draftAirtimeMode, draftCompletionBehavior, draftPausedSectionMode, draftRelationMode]
  );

  return (
    <SheetRouteFrame onClose={close} label="Settings" maxWidth={512}>
      <View className="min-h-0 flex-1">
        <SheetHeader title="Settings" onClose={close} closeLabel="Close settings">
          {notice || error ? (
            <View className="gap-1 pb-2">
              {notice ? (
                <Text accessibilityRole="alert" className="text-xs text-success">
                  {notice}
                </Text>
              ) : null}
              {error ? (
                <Text accessibilityRole="alert" className="text-xs text-primary">
                  {error}
                </Text>
              ) : null}
            </View>
          ) : null}
        </SheetHeader>

        <SheetScrollView
          className="flex-1"
          contentContainerClassName="px-page-gutter pt-2"
          contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        >
          <View className="gap-5">
            <View>
              <View className="pb-0">
                <Text className="text-[13px] font-bold uppercase tracking-wide text-text-secondary">
                  Viewing preferences
                </Text>
              </View>
              <View className="gap-6 pt-3">
                {animeGroups.map((group) => (
                  <PreferenceControl
                    key={group.title}
                    title={group.title}
                    icon={group.icon}
                    options={group.options}
                    disabled={isSavingAnimeSettings}
                  />
                ))}
                {hasDraftChanges ? (
                  <View className="flex-row justify-end gap-2 border-t border-border-default pt-4">
                    <Pressable
                      accessibilityRole="button"
                      disabled={!hasDraftChanges || isSavingAnimeSettings}
                      onPress={cancelChanges}
                      className="min-h-12 items-center justify-center rounded-full border border-border-default bg-bg-surface px-5"
                      style={{ opacity: !hasDraftChanges || isSavingAnimeSettings ? 0.45 : 1 }}
                    >
                      <Text className="text-sm font-bold text-text-secondary">Cancel</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={!hasDraftChanges || isSavingAnimeSettings}
                      onPress={saveAnimeSettings}
                      className="min-h-12 flex-row items-center justify-center gap-2 rounded-full bg-primary px-5"
                      style={{ opacity: !hasDraftChanges || isSavingAnimeSettings ? 0.45 : 1 }}
                    >
                      {isSavingAnimeSettings ? (
                        <BrandLoader compact onPrimary />
                      ) : (
                        <Ionicons name="checkmark" size={17} color="#ffffff" />
                      )}
                      <Text className="text-sm font-black text-white">Save</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </View>

            <WatchlistPushPreference mode={watchlistAirtimeMode} />

            <View className="gap-3">
              <View className="pb-0">
                <Text className="text-[13px] font-bold uppercase tracking-wide text-text-secondary">
                  Data and maintenance
                </Text>
              </View>
              <View className="overflow-hidden rounded-[20px] bg-bg-surface">
                <SettingsRow
                  title="Refresh stats"
                  caption="Watch totals"
                  icon="bar-chart-outline"
                  busy={isRefreshingStats}
                  disabled={!isAuthenticated}
                  onPress={refreshStats}
                />
                <View className="ml-[64px] h-px bg-white/10" />
                <SettingsRow
                  title="Refresh shows"
                  caption="Tracking data"
                  icon="refresh-outline"
                  busy={isRepairingTracking}
                  disabled={!isAuthenticated}
                  onPress={refreshShows}
                />
                <View className="ml-[64px] h-px bg-white/10" />
                <SettingsRow
                  title="TV Time import"
                  caption="Archive tools"
                  navigates
                  icon="cloud-upload-outline"
                  onPress={() => router.push("/import")}
                />
              </View>
            </View>

            <View className="gap-3">
              <Text className="text-[13px] font-bold uppercase tracking-wide text-text-secondary">
                Help & Privacy
              </Text>
              <View className="overflow-hidden rounded-[20px] bg-bg-surface">
                <SettingsRow
                  title="Privacy policy"
                  icon="shield-checkmark-outline"
                  external
                  onPress={() => Linking.openURL("https://showtrackerapp.netlify.app/privacy.html")}
                />
                <View className="ml-[64px] h-px bg-white/10" />
                <SettingsRow
                  title="Support"
                  icon="help-circle-outline"
                  external
                  onPress={() => Linking.openURL("https://showtrackerapp.netlify.app/support.html")}
                />
              </View>
            </View>

            <View className="gap-3">
              <Text className="text-[13px] font-bold uppercase tracking-wide text-text-secondary">Account</Text>
              <View className="overflow-hidden rounded-[20px] bg-bg-surface">
                <SettingsRow
                  title="Sign out"
                  icon="log-out-outline"
                  danger
                  disabled={!isAuthenticated || isSigningOut}
                  onPress={() => setShowSignOutConfirm(true)}
                />
              </View>
              {signOutError ? (
                <Text accessibilityRole="alert" className="text-sm text-primary">
                  {signOutError}
                </Text>
              ) : null}
            </View>

            <View className="gap-3">
              <Text className="text-[13px] font-bold uppercase tracking-wide text-text-secondary">
                Account deletion
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={!isAuthenticated}
                onPress={() => {
                  setDeleteConfirmation("");
                  setDeleteError(null);
                  setShowDeleteConfirm(true);
                }}
                className="min-h-12 rounded-2xl border border-primary/40 bg-primary/10 px-4 py-3"
              >
                <Text className="text-center text-sm font-bold text-primary">Delete account</Text>
              </Pressable>
            </View>
          </View>
          {drawerBottomInset > 0 ? <View style={{ height: drawerBottomInset }} /> : null}
        </SheetScrollView>
        <Modal visible={showSignOutConfirm} transparent animationType="fade" onRequestClose={closeSignOut}>
          <DialogBackdrop>
            <Pressable className="absolute inset-0" focusable={false} onPress={closeSignOut} />
            <View className="dialog-panel max-w-confirmation">
              <CardTopGlow />
              <View className="items-center px-dialog-gutter py-8">
                <View className="mb-4 h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <Ionicons name="log-out-outline" size={32} color="#ef4444" />
                </View>
                <Text className="text-xl font-display text-text-primary">Sign Out?</Text>
                <Text className="mt-2 text-center text-sm text-text-secondary">
                  Are you sure you want to sign out of your account?
                </Text>
                <View className="mt-6 w-full flex-row gap-3">
                  <Pressable
                    accessibilityRole="button"
                    disabled={isSigningOut}
                    onPress={closeSignOut}
                    className="flex-1 items-center justify-center rounded-lg border-2 border-border-default bg-bg-elevated py-3.5"
                  >
                    <Text className="text-sm font-bold text-text-primary">Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Sign out"
                    disabled={isSigningOut}
                    onPress={requestSignOut}
                    className="flex-1 items-center justify-center border-2 border-primary bg-primary py-3.5"
                  >
                    <Text className="text-sm font-black uppercase tracking-wide text-white">Sign Out</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </DialogBackdrop>
        </Modal>

        <Modal
          visible={showDeleteConfirm}
          transparent
          animationType="fade"
          onRequestClose={() => {
            if (!isDeletingAccount) setShowDeleteConfirm(false);
          }}
        >
          <DialogBackdrop avoidKeyboard>
            <View className="dialog-panel max-w-confirmation">
              <ScrollView
                className="shrink"
                contentContainerClassName="gap-4 p-dialog-gutter"
                keyboardShouldPersistTaps="handled"
              >
                <Text className="text-xl font-display text-text-primary">Delete your account?</Text>
                <Text className="text-sm leading-5 text-text-secondary">
                  This permanently removes your account, library, watched history, favorites, lists, preferences
                  and shared links. It cannot be undone.
                </Text>
                <Text className="text-sm leading-5 text-text-secondary">
                  You will be signed out now. Data removal normally completes within 24 hours. Type DELETE to
                  confirm.
                </Text>
                <TextInput
                  accessibilityLabel="Type DELETE to confirm account deletion"
                  value={deleteConfirmation}
                  onChangeText={setDeleteConfirmation}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!isDeletingAccount}
                  keyboardAppearance="dark"
                  selectionColor="#f87171"
                  placeholder="DELETE"
                  placeholderTextColor="#a1a1aa"
                  className="min-h-12 rounded-2xl border border-border-default bg-bg-base px-3 text-[16px] text-text-primary"
                />
                {deleteError ? (
                  <Text accessibilityRole="alert" className="text-sm text-primary">
                    {deleteError}
                  </Text>
                ) : null}
                <View className="flex-row gap-3">
                  <Pressable
                    accessibilityRole="button"
                    disabled={isDeletingAccount}
                    onPress={() => setShowDeleteConfirm(false)}
                    className="min-h-12 flex-1 items-center justify-center rounded-lg border border-border-default"
                  >
                    <Text className="font-bold text-text-primary">Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={deleteConfirmation !== "DELETE" || isDeletingAccount}
                    onPress={deleteAccount}
                    className="min-h-12 flex-1 items-center justify-center rounded-lg bg-primary"
                    style={{ opacity: deleteConfirmation !== "DELETE" || isDeletingAccount ? 0.45 : 1 }}
                  >
                    <Text className="font-bold text-white">
                      {isDeletingAccount ? "Deleting..." : "Delete account"}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </DialogBackdrop>
        </Modal>
      </View>
    </SheetRouteFrame>
  );
}

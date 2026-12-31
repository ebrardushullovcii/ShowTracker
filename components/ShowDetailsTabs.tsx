import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { parsePersonId } from "@/lib/people";
import { PersonPhoto } from "./PersonPhoto";
import { useEffect, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { SegmentedControl, type SegmentOption } from "@/components/SegmentedControl";
import { BrandLoader } from "@/components/BrandLoader";
import type { ShowCastMember, ShowCredits, ShowCrewMember } from "@/lib/api/credits";

type DetailsTab = "overview" | "cast" | "crew" | "media";

type ShowDetailsTabsProps = {
  /** Renders the existing overview block; `inCard` trims margins inside the tab card. */
  renderOverview: (inCard: boolean) => ReactNode;
  credits: ShowCredits | null;
  isLoadingCredits: boolean;
  /** The artwork and videos, or null when the title has none to offer. Drawn only while its tab is open. */
  renderMedia: (() => ReactNode) | null;
};

const GRID_GAP = 10;
const ROWS_BEFORE_SHOW_ALL = 4;
const SINGLE_COLUMN_BEFORE_SHOW_ALL = 6;

type CreditTag = { label: string; tone: "default" | "voice" | "main" | "roles" };

const tagToneClass: Record<CreditTag["tone"], { box: string; text: string }> = {
  default: { box: "border-border-bright bg-bg-surface", text: "text-text-secondary" },
  voice: { box: "border-accent/40 bg-accent/10", text: "text-accent" },
  main: { box: "border-warning/40 bg-warning/10", text: "text-warning" },
  roles: { box: "border-primary/40 bg-primary/10", text: "text-red-300" },
};

function columnsForWidth(width: number) {
  if (width >= 740) return 3;
  if (width >= 500) return 2;
  return 1;
}

// Before the grid measures itself, guess its width from the window so the
// first paint already has cards (desktop adds the sidebar and page padding).
function estimateGridWidth(windowWidth: number) {
  return windowWidth >= 1024 ? Math.min(windowWidth - 180, 860) : windowWidth - 32;
}

function isCharacterCredit(member: ShowCastMember) {
  return member.id.startsWith("anilist:character:");
}

function castTags(member: ShowCastMember): CreditTag[] {
  const tags: CreditTag[] = [];
  if (member.isMainCharacter) tags.push({ label: "Main", tone: "main" });
  if (member.isVoice) {
    const language = member.voiceLanguage;
    tags.push({
      label: language === "Japanese" ? "JP voice" : language ? `${language} voice` : "Voice",
      tone: "voice",
    });
  }
  if (member.roleCount && !member.isVoice) {
    tags.push({ label: `${member.roleCount} roles`, tone: "roles" });
  }
  if (member.episodeCount) {
    tags.push({ label: `${member.episodeCount} eps`, tone: "default" });
  }
  return tags;
}

function creditLine(crew: ShowCrewMember[]) {
  const withJob = (pattern: RegExp) =>
    crew.filter((member) => member.job.split(", ").some((job) => pattern.test(job)));
  const creators = withJob(/^Creator$/);
  if (creators.length > 0) {
    return { label: "Created by", members: creators };
  }
  const directors = withJob(/^Director$/);
  if (directors.length > 0) {
    return { label: "Directed by", members: directors };
  }
  return null;
}

function CreditCard({
  personId,
  title,
  subtitle,
  imageUri,
  badgeUri,
  tags,
  isSingleColumn,
}: {
  personId?: string;
  title: string;
  subtitle?: string;
  imageUri?: string;
  badgeUri?: string;
  tags: CreditTag[];
  isSingleColumn: boolean;
}) {
  const photoWidth = isSingleColumn ? 52 : 60;
  const photoHeight = isSingleColumn ? 70 : 80;

  const linked = personId && parsePersonId(personId);
  const content = (
    <View className="flex-row items-start gap-3 p-2">
      <View style={{ width: photoWidth, height: photoHeight }}>
        <PersonPhoto
          uri={imageUri}
          fallbackName={title}
          width={photoWidth}
          height={photoHeight}
        />
        {badgeUri ? (
          <View
            className="absolute overflow-hidden rounded-full border-2 border-bg-base bg-bg-elevated"
            style={{ right: -6, bottom: -6, width: 26, height: 26 }}
          >
            <Image source={{ uri: badgeUri }} style={{ width: 22, height: 22 }} resizeMode="cover" />
          </View>
        ) : null}
      </View>
      <View className="min-w-0 flex-1 pt-0.5">
        <Text
          className={`${isSingleColumn ? "text-sm" : "text-[13px]"} font-title leading-snug text-text-primary`}
          numberOfLines={2}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text className="mt-0.5 text-xs leading-snug text-text-secondary" numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
        {tags.length > 0 ? (
          <View className="mt-1.5 flex-row flex-wrap gap-1">
            {tags.map((tag) => (
              <View
                key={tag.label}
                className={`rounded border px-1.5 py-0.5 ${tagToneClass[tag.tone].box}`}
              >
                <Text
                  className={`text-[9px] font-black uppercase tracking-[0.8px] ${tagToneClass[tag.tone].text}`}
                >
                  {tag.label}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
      {linked ? <Ionicons name="chevron-forward" size={15} color="#a1a1aa" style={{ alignSelf: "center" }} /> : null}
    </View>
  );
  const box = "flex-1 rounded-[10px] border border-border-default bg-bg-base";
  if (!linked || !personId) return <View className={box}>{content}</View>;
  return (
    <Link push href={{ pathname: "/person/[id]", params: { id: personId } }} asChild>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={[title, personId.startsWith("anilist:staff:") && tags.length ? `Voiced by ${subtitle}` : subtitle, ...tags.map(t => t.label), "Open profile"].filter(Boolean).join(", ")}
        className={`${box} hover:border-primary/60 active:bg-bg-elevated`}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      >
        {content}
      </Pressable>
    </Link>
  );
}

function CreditGrid<T>({
  items,
  keyOf,
  renderItem,
}: {
  items: T[];
  keyOf: (item: T) => string;
  renderItem: (item: T, isSingleColumn: boolean) => ReactNode;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const columns = columnsForWidth(measuredWidth || estimateGridWidth(windowWidth));
  const isSingleColumn = columns === 1;
  const collapsedCount = isSingleColumn ? SINGLE_COLUMN_BEFORE_SHOW_ALL : columns * ROWS_BEFORE_SHOW_ALL;
  const canCollapse = items.length > collapsedCount;
  const visibleItems = showAll || !canCollapse ? items : items.slice(0, collapsedCount);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = Math.floor(event.nativeEvent.layout.width);
    if (nextWidth !== measuredWidth) setMeasuredWidth(nextWidth);
  };

  return (
    <View onLayout={handleLayout}>
      <View className="flex-row flex-wrap" style={{ margin: -GRID_GAP / 2 }}>
        {visibleItems.map((item) => (
          <View
            key={keyOf(item)}
            className="flex-row"
            style={{ width: `${100 / columns}%`, padding: GRID_GAP / 2 }}
          >
            {renderItem(item, isSingleColumn)}
          </View>
        ))}
      </View>
      {canCollapse ? (
        <Pressable
          onPress={() => setShowAll((current) => !current)}
          accessibilityRole="button"
          className="mt-3 items-center rounded-lg border border-border-bright bg-bg-elevated py-2.5"
          style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
        >
          <Text className="text-[11px] font-black uppercase tracking-[1px] text-text-secondary">
            {showAll ? "Show less" : `Show all ${items.length}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function ShowDetailsTabs({ renderOverview, credits, isLoadingCredits, renderMedia }: ShowDetailsTabsProps) {
  const router = useRouter();
  const { creditsTab } = useLocalSearchParams<{ creditsTab?: string }>();
  const [activeTab, setActiveTab] = useState<DetailsTab>(
    creditsTab === "cast" || creditsTab === "crew" || creditsTab === "media" ? creditsTab : "overview"
  );
  const { width, fontScale } = useWindowDimensions();
  const cast = credits?.cast ?? [];
  const crew = credits?.crew ?? [];
  const hasCastTab = isLoadingCredits || cast.length > 0;
  const hasCrewTab = isLoadingCredits || crew.length > 0;

  const hasMediaTab = renderMedia !== null;

  useEffect(() => {
    if (
      (activeTab === "cast" && !hasCastTab) ||
      (activeTab === "crew" && !hasCrewTab) ||
      (activeTab === "media" && !hasMediaTab)
    ) {
      setActiveTab("overview");
    }
  }, [activeTab, hasCastTab, hasCrewTab, hasMediaTab]);

  if (!hasCastTab && !hasCrewTab && !hasMediaTab) {
    return <>{renderOverview(false)}</>;
  }

  const characters = cast.some(isCharacterCredit);
  // With four tabs the control moves counts to a second line below this width. A phone goes without them.
  const roomy = width / fontScale;
  const fourTabs = hasCastTab && hasCrewTab && hasMediaTab;
  const showCounts = !fourTabs || roomy >= (characters ? 560 : 420);
  const tabs: SegmentOption<DetailsTab>[] = [{ value: "overview", label: "Overview" }];
  if (hasCastTab) {
    tabs.push({
      value: "cast",
      label: characters && !(fourTabs && roomy < 360) ? "Characters" : "Cast",
      count: (showCounts && cast.length) || undefined,
      accessibilityLabel: !cast.length
        ? undefined
        : characters
          ? `Characters, ${cast.length} listed`
          : `Cast, ${cast.length} member${cast.length === 1 ? "" : "s"}`,
    });
  }
  if (hasCrewTab) {
    tabs.push({
      value: "crew",
      label: "Crew",
      count: (showCounts && crew.length) || undefined,
      accessibilityLabel: crew.length ? `Crew, ${crew.length} member${crew.length === 1 ? "" : "s"}` : undefined,
    });
  }
  if (hasMediaTab) tabs.push({ value: "media", label: "Media" });
  const credit = creditLine(crew);

  const loadingState = (
    <View className="flex-row items-center justify-center gap-2 py-6">
      <BrandLoader compact />
      <Text className="text-xs text-text-secondary">Loading credits...</Text>
    </View>
  );

  return (
    <View className="mb-5">
      <SegmentedControl
        tabs
        compact
        className="mb-4"
        options={tabs}
        value={activeTab}
        onValueChange={(tab) => {
          setActiveTab(tab);
          // Browser Back can reconstruct the initial deep link from its URL.
          if (Platform.OS === "web") router.setParams({ creditsTab: tab });
        }}
      />

      {activeTab === "overview" ? renderOverview(true) : null}

      {activeTab === "cast" ? (
        isLoadingCredits && cast.length === 0 ? (
          loadingState
        ) : (
          <View>
            {credit ? (
              <View className="mb-1 flex-row flex-wrap items-center gap-x-2">
                <Text className="text-[13px] text-text-secondary">{credit.label}</Text>
                {credit.members.map(member => parsePersonId(member.id) ? (
                  <Link push key={member.id} href={{ pathname: "/person/[id]", params: { id: member.id } }} asChild>
                    <Pressable accessibilityRole="link" className="min-h-11 min-w-11 justify-center">
                      <Text className="text-[13px] font-title text-text-primary underline">{member.name}</Text>
                    </Pressable>
                  </Link>
                ) : <Text key={member.id} className="text-text-primary">{member.name}</Text>)}
              </View>
            ) : null}
            <CreditGrid
              items={cast}
              keyOf={(member) => member.id}
              renderItem={(member, isSingleColumn) => {
                const isCharacter = isCharacterCredit(member);
                return (
                  <CreditCard
                    personId={isCharacter ? member.voiceActorId : member.id}
                    title={(isCharacter ? member.character : member.name) ?? member.name}
                    subtitle={isCharacter ? member.name || undefined : member.character}
                    imageUri={isCharacter ? member.characterImageUrl : member.photoUrl}
                    badgeUri={isCharacter ? member.photoUrl : undefined}
                    tags={castTags(member)}
                    isSingleColumn={isSingleColumn}
                  />
                );
              }}
            />
          </View>
        )
      ) : null}

      {activeTab === "crew" ? (
        isLoadingCredits && crew.length === 0 ? (
          loadingState
        ) : (
          <CreditGrid
            items={crew}
            keyOf={(member) => member.id}
            renderItem={(member, isSingleColumn) => (
              <CreditCard
                personId={member.id}
                title={member.name}
                subtitle={member.job}
                imageUri={member.photoUrl}
                tags={[]}
                isSingleColumn={isSingleColumn}
              />
            )}
          />
        )
      ) : null}

      {activeTab === "media" ? renderMedia?.() : null}
    </View>
  );
}

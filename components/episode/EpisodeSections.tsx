import { Link } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { PersonPhoto } from "@/components/PersonPhoto";
import { Pulse } from "@/components/Pulse";
import { WatchCheck } from "@/components/WatchCheck";
import type { EpisodePerson } from "@/lib/api/episode-details";
import type { summarizeWatchHistory } from "@/lib/episodes/details";
import { parsePersonId } from "@/lib/people";

export function EpisodeSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="text-[17px] font-display text-text-primary" style={{ letterSpacing: -0.3 }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

const historyDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Dates are when it was marked, which for a whole season at once is not when each was seen. */
export function WatchHistoryCard({ history }: { history: ReturnType<typeof summarizeWatchHistory> | "loading" }) {
  if (history === null) return null;
  const loading = history === "loading";
  const rows = loading ? [] : history.count > 1
    ? [["First marked", history.first], ["Last marked", history.latest]] as const
    : [["Marked watched", history.latest]] as const;
  return (
    <EpisodeSection title="Your watch history">
      <View className="flex-row items-center gap-3 rounded-[16px] bg-bg-surface px-4 py-3.5">
        <WatchCheck checked size={28} />
        {loading ? (
          <Pulse className="h-10 flex-1 justify-center gap-2">
            <View className="h-3 w-2/5 rounded-full bg-white/10" />
            <View className="h-3 w-3/5 rounded-full bg-white/10" />
          </Pulse>
        ) : (
          <View className="min-h-10 flex-1 justify-center gap-0.5">
            <Text className="text-[15px] font-title text-text-primary">
              {history.count > 1 ? `Watched ${history.count} times` : "Watched once"}
            </Text>
            {rows.map(([label, at]) => (
              <Text key={label} className="text-[13px] leading-[19px] text-text-secondary">
                {label} {at ? historyDate.format(at) : "· date not recorded"}
              </Text>
            ))}
          </View>
        )}
      </View>
    </EpisodeSection>
  );
}

function PersonLink({ person, label, className, children }: {
  person: EpisodePerson;
  label: string;
  className: string;
  children: ReactNode;
}) {
  if (!parsePersonId(person.id)) return <View className={className}>{children}</View>;
  return (
    <Link push href={{ pathname: "/person/[id]", params: { id: person.id } }} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={`${label}, open profile`} className={`${className} active:opacity-70`}>
        {children}
      </Pressable>
    </Link>
  );
}

const PHOTO = { width: 92, height: 122 };

export function GuestStars({ guests, desktop }: { guests: EpisodePerson[]; desktop: boolean }) {
  const cards = guests.map((person) => (
    <PersonLink
      key={person.id}
      person={person}
      label={person.role ? `${person.name} as ${person.role}` : person.name}
      className="w-[92px]"
    >
      <PersonPhoto uri={person.photoUrl} fallbackName={person.name} {...PHOTO} />
      <Text numberOfLines={2} className="mt-2 text-[13px] font-title leading-[17px] text-text-primary">{person.name}</Text>
      {person.role ? (
        <Text numberOfLines={2} className="mt-0.5 text-xs leading-4 text-text-secondary">{person.role}</Text>
      ) : null}
    </PersonLink>
  ));
  return (
    <EpisodeSection title="Guest stars">
      {/* A mouse has no way along a row that scrolls sideways. */}
      {desktop ? (
        <View className="flex-row flex-wrap gap-x-3 gap-y-5">{cards}</View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0, marginHorizontal: -16 }}
          contentContainerStyle={{ gap: 12, paddingHorizontal: 16 }}
        >
          {cards}
        </ScrollView>
      )}
    </EpisodeSection>
  );
}

export function EpisodeCrew({ directors, writers }: { directors: EpisodePerson[]; writers: EpisodePerson[] }) {
  const rows = [
    { label: "Directed by", people: directors },
    { label: "Written by", people: writers },
  ].filter((row) => row.people.length > 0);
  if (!rows.length) return null;
  return (
    <View className="rounded-[16px] bg-bg-surface px-4 py-1">
      {rows.map((row, at) => (
        <View key={row.label} className={`flex-row items-start gap-3 ${at ? "border-t border-border-default" : ""}`}>
          <Text className="w-[84px] py-3 text-[13px] leading-5 text-text-secondary">{row.label}</Text>
          <View className="flex-1 flex-row flex-wrap gap-x-4">
            {row.people.map((person) => (
              <PersonLink key={person.id} person={person} label={`${row.label} ${person.name}`} className="min-h-11 justify-center">
                <Text className="text-[15px] font-label text-text-primary">{person.name}</Text>
              </PersonLink>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

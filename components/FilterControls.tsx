import { DisclosureChevron } from "@/components/DisclosureChevron";
import { selectionKeys } from "@/lib/selection-keys";
import { SelectionFill } from "@/components/SelectionFill";
import { Children, useEffect, useState, type ReactNode } from "react";
import { Keyboard, Pressable, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ClearFilterChip, DropdownFilterChip } from "@/components/FilterBar";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SearchInput, type SearchInputProps } from "@/components/SearchInput";
import { SheetHeader } from "@/components/SheetHeader";

export type FilterOption = { value: string; label: string; count?: number };

type FilterControlsProps = {
  onSheetVisibilityChange?: (visible: boolean) => void;
  statuses?: FilterOption[];
  selectedStatus?: string;
  onSelectStatus?: (value: string) => void;
  genres: FilterOption[];
  selectedGenres: string[];
  onToggleGenre: (value: string) => void;
  onClearGenres: () => void;
  years: FilterOption[];
  selectedYear: string;
  onSelectYear: (value: string) => void;
  ratings: FilterOption[];
  selectedRating: string;
  onSelectRating: (value: string) => void;
  hasActiveFilters: boolean;
  onClearAll: () => void;
  /** Shown on the genre sheet's done button, for example "24 titles". */
  resultLabel?: string;
  heading?: string;
  search?: SearchInputProps;
  hideFilters?: boolean;
  className?: string;
};

type OpenSheet = "genres" | "year" | "rating" | "status" | null;

function genreChipLabel(genres: FilterOption[], selected: string[]) {
  if (selected.length === 0) return "Genre";
  return genres.find((option) => option.value === selected[0])?.label ?? selected[0];
}

/** One filter sheet for compact layouts, with an optional trailing search action. */
export function FilterControls({
  onSheetVisibilityChange,
  statuses,
  selectedStatus,
  onSelectStatus,
  genres,
  selectedGenres,
  onToggleGenre,
  onClearGenres,
  years,
  selectedYear,
  onSelectYear,
  ratings,
  selectedRating,
  onSelectRating,
  hasActiveFilters,
  onClearAll,
  resultLabel,
  heading,
  search,
  hideFilters,
  className,
}: FilterControlsProps) {
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const { width, fontScale } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible || !onSheetVisibilityChange) return;
    onSheetVisibilityChange(true);
    return () => onSheetVisibilityChange(false);
  }, [visible, onSheetVisibilityChange]);

  const close = () => {
    setVisible(false);
    setOpenSheet(null);
  };
  const yearLabel = years.find((option) => option.value === selectedYear)?.label ?? selectedYear;

  const statusLabel = selectedStatus ? statuses?.find((o) => o.value === selectedStatus)?.label : undefined;
  const sections = [
    {
      key: "status",
      title: "Status",
      options: statuses ?? [],
      value: selectedStatus ?? "",
      label: statusLabel,
      select: onSelectStatus,
    },
    {
      key: "genres",
      title: "Genre",
      options: genres,
      value: "",
      label: selectedGenres.map((value) => genres.find((g) => g.value === value)?.label ?? value).join(", "),
      select: onToggleGenre,
    },
    { key: "year", title: "Year", options: years, value: selectedYear, label: yearLabel, select: onSelectYear },
    {
      key: "rating",
      title: "Rating",
      options: ratings,
      value: selectedRating,
      label: selectedRating && selectedRating + "+",
      select: onSelectRating,
    },
  ] as const;
  const activeLabels = sections.filter((section) => section.label).map((section) => section.label);
  const activeCount =
    selectedGenres.length + Number(!!selectedStatus) + Number(!!selectedYear) + Number(!!selectedRating);
  if (search || width < 720 || statuses?.length || heading) {
    const defaultSection =
      sections.find((section) => section.label) ?? sections.find((section) => section.options.length);
    const open = () => {
      Keyboard.dismiss();
      setOpenSheet(
        defaultSection?.key === "genres" && !selectedGenres.length ? null : (defaultSection?.key ?? null)
      );
      setVisible(true);
    };
    const filterButton = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasActiveFilters ? "Filters, " + activeLabels.join(", ") : "Filters"}
        aria-expanded={visible}
        accessibilityState={{ expanded: visible }}
        onPress={open}
        className={
          search
            ? "h-12 min-w-[52px] flex-row items-center justify-center gap-1.5 px-3 active:opacity-60"
            : "min-h-12 flex-row items-center gap-1.5 active:opacity-60"
        }
      >
        {search ? <View className="absolute left-0 h-6 w-px bg-white/15" /> : null}
        <Ionicons name="options-outline" size={search ? 23 : 19} color="#f87171" />
        {!search ? <Text className="text-[15px] font-semibold text-red-400">Filters</Text> : null}
        {hasActiveFilters ? (
          <View className="min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1">
            <Text className="text-xs font-bold text-white">{activeCount}</Text>
          </View>
        ) : null}
      </Pressable>
    );
    return (
      <View className={className}>
        {search ? (
          <SearchInput {...search} trailing={hideFilters ? null : filterButton} />
        ) : (
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-2">
              {heading ? (
                <Text accessibilityRole="header" className="text-xl font-bold tracking-tight text-white">
                  {heading}
                </Text>
              ) : null}
              {resultLabel ? <Text className="text-sm text-text-secondary">{resultLabel}</Text> : null}
            </View>
            {filterButton}
          </View>
        )}
        {hasActiveFilters && !hideFilters ? (
          <View className="mt-1 flex-row items-center gap-2">
            <Pressable
              onPress={open}
              accessibilityRole="button"
              className="min-h-11 min-w-0 flex-1 justify-center active:opacity-70"
            >
              <Text className="text-sm font-semibold text-red-300" numberOfLines={2}>
                {activeLabels.join(" · ")}
                {search && resultLabel ? (
                  <Text className="font-normal text-text-secondary"> · {resultLabel}</Text>
                ) : null}
              </Text>
            </Pressable>
            <ClearFilterChip label="Clear" onPress={onClearAll} />
          </View>
        ) : null}
        <Sheet visible={visible} onClose={close} size="tall" label="Filters">
          <SheetHeader
            title="Filters"
            onClose={close}
            closeLabel="Close filters"
            actionLabel={hasActiveFilters ? "Reset" : undefined}
            onAction={onClearAll}
          />
          <SheetScrollView className="flex-1" contentContainerClassName="p-dialog-gutter">
            <View className="overflow-hidden rounded-[20px] bg-bg-base">
              {sections
                .filter((section) => section.options.length > 0)
                .map((section, index) => {
                  const expanded = openSheet === section.key;
                  const multi = section.key === "genres";
                  const columns =
                    section.key === "year"
                      ? width < 360 || fontScale > 1.2
                        ? 3
                        : 4
                      : width < 360 || fontScale > 1.25
                        ? 1
                        : 2;
                  return (
                    <View key={section.key} className={index ? "border-t border-white/10" : ""}>
                      <Pressable
                        accessibilityRole="button"
                        aria-expanded={expanded}
                        accessibilityState={{ expanded }}
                        onPress={() => setOpenSheet(expanded ? null : section.key)}
                        className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/5"
                      >
                        <Text className="text-base font-semibold text-white">{section.title}</Text>
                        <Text numberOfLines={1} className="flex-1 text-right text-sm text-text-secondary">
                          {expanded ? "" : section.label || "Any"}
                        </Text>
                        <DisclosureChevron expanded={expanded} />
                      </Pressable>
                      {expanded && section.key === "status" ? (
                        <View className="pb-2">
                          {section.options.map((option) => {
                            const selected = section.value === option.value;
                            return (
                              <Pressable
                                key={option.value}
                                accessibilityRole="radio"
                                {...selectionKeys}
                                accessibilityLabel={option.label}
                                aria-checked={selected}
                                accessibilityState={{ checked: selected }}
                                onPress={() => section.select?.(selected ? "" : option.value)}
                                className={`min-h-12 flex-row items-center gap-3 px-4 active:bg-white/10 ${selected ? "bg-primary/15" : "border-t border-white/5"}`}
                              >
                                <Text className="flex-1 text-[15px] font-medium text-zinc-100">
                                  {option.label}
                                </Text>
                                {option.count != null ? (
                                  <Text className="text-sm text-text-secondary">{option.count}</Text>
                                ) : null}
                                <View className="w-5">
                                  {selected ? <Ionicons name="checkmark" size={20} color="#f87171" /> : null}
                                </View>
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : expanded ? (
                        <View className="px-3 pb-3">
                          <TileGrid columns={columns}>
                            {section.options.map((option) => {
                              const selected = multi
                                ? selectedGenres.includes(option.value)
                                : section.value === option.value;
                              return (
                                <OptionTile
                                  key={option.value}
                                  label={option.label}
                                  selected={selected}
                                  multi={multi}
                                  centered={section.key === "year"}
                                  onPress={() => section.select?.(!multi && selected ? "" : option.value)}
                                />
                              );
                            })}
                          </TileGrid>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
            </View>
          </SheetScrollView>
          <View className="p-dialog-gutter">
            <Pressable
              accessibilityRole="button"
              onPress={close}
              className="min-h-[50px] items-center justify-center rounded-full bg-primary active:opacity-80"
            >
              <Text className="text-base font-bold text-white">
                {resultLabel ? "Show " + resultLabel : "Done"}
              </Text>
            </Pressable>
          </View>
        </Sheet>
      </View>
    );
  }

  return (
    <View className={className}>
      <View className="flex-row flex-wrap justify-center gap-2">
        {genres.length > 0 ? (
          <DropdownFilterChip
            label={genreChipLabel(genres, selectedGenres)}
            // Kept outside the label so a long genre name cannot truncate the count.
            suffix={selectedGenres.length > 1 ? `+${selectedGenres.length - 1}` : undefined}
            active={selectedGenres.length > 0}
            open={openSheet === "genres"}
            onPress={() => setOpenSheet("genres")}
            onClear={onClearGenres}
            clearAccessibilityLabel="Clear genre filter"
          />
        ) : null}
        {years.length > 0 ? (
          <DropdownFilterChip
            label={selectedYear ? yearLabel : "Year"}
            active={Boolean(selectedYear)}
            open={openSheet === "year"}
            onPress={() => setOpenSheet("year")}
            onClear={() => onSelectYear("")}
            clearAccessibilityLabel="Clear year filter"
          />
        ) : null}
        {ratings.length > 0 ? (
          <DropdownFilterChip
            label={selectedRating ? `★ ${selectedRating}+` : "Rating"}
            active={Boolean(selectedRating)}
            open={openSheet === "rating"}
            onPress={() => setOpenSheet("rating")}
            onClear={() => onSelectRating("")}
            clearAccessibilityLabel="Clear rating filter"
          />
        ) : null}
        {hasActiveFilters ? <ClearFilterChip label="Clear all" onPress={onClearAll} /> : null}
      </View>

      <Sheet visible={openSheet === "genres"} onClose={close} label="Genres">
        <SheetHeader
          title="Genres"
          detail={selectedGenres.length > 0 ? `${selectedGenres.length} selected` : "Pick any"}
          onClose={close}
          closeLabel="Close genre filter"
        />
        <SheetScrollView className="shrink" contentContainerClassName="p-dialog-gutter">
          <TileGrid columns={2}>
            {genres.map((option) => (
              <OptionTile
                key={option.value}
                label={option.label}
                selected={selectedGenres.includes(option.value)}
                multi
                onPress={() => onToggleGenre(option.value)}
              />
            ))}
          </TileGrid>
        </SheetScrollView>
        <View className="flex-row gap-3 border-t border-border-default p-dialog-gutter">
          <Pressable
            accessibilityRole="button"
            disabled={selectedGenres.length === 0}
            onPress={onClearGenres}
            className="min-h-12 flex-1 items-center justify-center rounded-xl border border-border-default bg-bg-elevated"
            style={{ opacity: selectedGenres.length === 0 ? 0.45 : 1 }}
          >
            <Text className="text-[15px] font-bold text-text-primary">Clear</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={close}
            className="min-h-12 flex-[2] items-center justify-center rounded-xl bg-primary"
          >
            <Text className="text-[15px] font-black text-white">
              {resultLabel ? `Show ${resultLabel}` : "Done"}
            </Text>
          </Pressable>
        </View>
      </Sheet>

      <Sheet visible={openSheet === "year"} onClose={close} label="Release year">
        <SheetHeader title="Release year" actionLabel="Done" onAction={close} />
        <SheetScrollView className="shrink" contentContainerClassName="gap-2 p-dialog-gutter">
          <OptionTile
            label="Any year"
            selected={!selectedYear}
            onPress={() => {
              onSelectYear("");
              close();
            }}
          />
          <TileGrid columns={4}>
            {years.map((option) => (
              <OptionTile
                key={option.value}
                label={option.label}
                selected={selectedYear === option.value}
                onPress={() => {
                  onSelectYear(option.value);
                  close();
                }}
                centered
              />
            ))}
          </TileGrid>
        </SheetScrollView>
      </Sheet>

      <Sheet visible={openSheet === "rating"} onClose={close} label="Minimum rating">
        <SheetHeader title="Minimum rating" actionLabel="Done" onAction={close} />
        <SheetScrollView className="shrink" contentContainerClassName="gap-2 p-dialog-gutter">
          <OptionTile
            label="Any rating"
            selected={!selectedRating}
            onPress={() => {
              onSelectRating("");
              close();
            }}
          />
          {ratings.map((option) => (
            <OptionTile
              key={option.value}
              label={`${option.value}+`}
              icon="star"
              selected={selectedRating === option.value}
              onPress={() => {
                onSelectRating(option.value);
                close();
              }}
            />
          ))}
        </SheetScrollView>
      </Sheet>
    </View>
  );
}

function OptionTile({
  label,
  selected,
  onPress,
  multi = false,
  centered = false,
  icon,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  multi?: boolean;
  centered?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  return (
    <Pressable
      accessibilityRole={multi ? "checkbox" : "radio"}
      {...selectionKeys}
      aria-checked={selected}
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      className={`min-h-12 flex-row items-center gap-1 rounded-[14px] px-2.5 py-2 active:opacity-70 ${
        centered ? "justify-center" : "justify-between"
      } ${selected ? "" : "bg-white/[0.07]"}`}
    >
      {selected ? <SelectionFill radius={14} /> : null}
      <View className="min-w-0 shrink flex-row items-center gap-1.5">
        {icon ? <Ionicons name={icon} size={15} color="#fbbf24" /> : null}
        <Text
          numberOfLines={2}
          className={`shrink text-[14px] ${selected ? "font-semibold text-white" : "font-medium text-zinc-200"}`}
        >
          {label}
        </Text>
      </View>
      {selected && !centered ? <Ionicons name="checkmark-circle" size={19} color="#fff" /> : null}
    </Pressable>
  );
}

const TILE_GAP = 8;

/** Even columns that have their final height on the first frame, so drawers open at the right size. */
function TileGrid({ columns, children }: { columns: number; children: ReactNode }) {
  const items = Children.toArray(children);
  const rows: ReactNode[][] = [];
  for (let index = 0; index < items.length; index += columns) {
    rows.push(items.slice(index, index + columns));
  }
  return (
    <View style={{ gap: TILE_GAP }}>
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} className="flex-row" style={{ gap: TILE_GAP }}>
          {Array.from({ length: columns }, (_, column) => (
            <View key={column} className="min-w-0 flex-1">
              {row[column] ?? null}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

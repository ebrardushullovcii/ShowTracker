import { CheckGlyph } from "./CheckGlyph";
import { FilterCheckbox } from "./FilterCheckbox";
import { RatingFilterPicker } from "./RatingFilterPicker";
import { YearWheelPicker } from "./YearWheelPicker";
import type { YearWheelHandle } from "./YearWheel";
import { ratingLabel, spokenRating, type RatingFilter, type RatingMode } from "@/lib/filters/rating";
import { selectionFeedback } from "@/lib/feedback";
import { DisclosureChevron } from "@/components/DisclosureChevron";
import { selectionKeys } from "@/lib/selection-keys";
import { SelectionFill } from "@/components/SelectionFill";
import { Children, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { Keyboard, Pressable, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ClearFilterChip, DropdownFilterChip } from "@/components/FilterBar";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SearchInput, type SearchInputProps } from "@/components/SearchInput";
import { SheetHeader } from "@/components/SheetHeader";

export type FilterOption = { value: string; label: string; count?: number };
export type FilterControlsHandle = { open: () => void };

type FilterControlsProps = {
  statuses?: FilterOption[];
  selectedStatuses?: string[];
  onToggleStatus?: (value: string) => void;
  onClearStatuses?: () => void;
  /** Search has one provider release status. Library has multiple tracking statuses. */
  singleStatus?: boolean;
  genres: FilterOption[];
  selectedGenres: string[];
  onToggleGenre: (value: string) => void;
  onClearGenres: () => void;
  selectedYear: string;
  onSelectYear: (value: string) => void;
  selectedRating: RatingFilter;
  onSelectRating: (value: RatingFilter) => void;
  hasActiveFilters: boolean;
  onClearAll: () => void;
  /** Shown on the sheet's done button, for example "24 titles". */
  resultLabel?: string;
  /** Use the screen header to open the sheet instead of an inline button. */
  externalTrigger?: Ref<FilterControlsHandle>;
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
  statuses = [],
  selectedStatuses = [],
  onToggleStatus,
  onClearStatuses,
  singleStatus,
  genres,
  selectedGenres,
  onToggleGenre,
  onClearGenres,
  selectedYear,
  onSelectYear,
  selectedRating,
  onSelectRating,
  hasActiveFilters,
  onClearAll,
  resultLabel,
  externalTrigger,
  heading,
  search,
  hideFilters,
  className,
}: FilterControlsProps) {
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const { width, fontScale } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  const wheel = useRef<YearWheelHandle>(null);
  const [wheelKey, setWheelKey] = useState(0);
  const [yearPreview, setYearPreview] = useState<string | null>(null);
  const [nextMode, setNextMode] = useState<RatingMode>("above");
  const close = () => {
    wheel.current?.finish();
    setVisible(false);
    setOpenSheet(null);
    setYearPreview(null);
    setWheelKey((key) => key + 1);
  };
  const reset = () => {
    wheel.current?.finish();
    setWheelKey((key) => key + 1);
    setYearPreview(null);
    setNextMode("above");
    onClearAll();
  };
  const statusLabel = selectedStatuses.length > 2
    ? selectedStatuses.length + " selected"
    : selectedStatuses.map((value) => statuses.find((option) => option.value === value)?.label).join(", ");
  const sections = [
    { key: "status", title: "Status", label: statusLabel, hidden: !statuses.length },
    {
      key: "genres", title: "Genre", hidden: !genres.length,
      label: selectedGenres.map((value) => genres.find((g) => g.value === value)?.label ?? value).join(", "),
    },
    { key: "year", title: "Year", label: selectedYear },
    { key: "rating", title: "Rating", label: selectedRating ? ratingLabel(selectedRating) : "" },
  ] as const;
  const available = sections.filter((section) => !("hidden" in section && section.hidden));
  const active = sections.filter((section) => section.label);
  const activeLabels = active.map((section) => section.label);
  const spoken = active.map((section) => section.key === "rating" ? spokenRating(selectedRating) : section.label).join(", ");
  const activeCount = selectedGenres.length + Number(!!statusLabel) + Number(!!selectedYear) + Number(!!selectedRating);
  const selectRating = (filter: RatingFilter) => {
    setNextMode("above");
    onSelectRating(filter);
  };
  const ratingPicker = (
    <RatingFilterPicker
      value={selectedRating}
      mode={selectedRating?.mode ?? nextMode}
      onModeChange={(mode) => {
        if (selectedRating) onSelectRating({ ...selectedRating, mode });
        else setNextMode(mode);
      }}
      onChange={selectRating}
    />
  );
  const yearPicker = (desktop: boolean) => (
    <YearWheelPicker
      key={wheelKey}
      ref={wheel}
      desktop={desktop}
      value={selectedYear}
      onPreview={setYearPreview}
      onChange={onSelectYear}
      onDone={close}
    />
  );
  const open = () => {
    Keyboard.dismiss();
    setOpenSheet(active[0]?.key ?? (statuses.length ? "status" : null));
    setVisible(true);
  };
  useImperativeHandle(externalTrigger, () => ({ open }));
  if (externalTrigger || search || width < 720 || statuses.length || heading) {
    const filterButton = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasActiveFilters ? "Filters, " + spoken : "Filters"}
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
        {externalTrigger ? null : search ? (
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
          <View className={`flex-row items-center gap-2 ${externalTrigger ? "mb-4" : "mt-1"}`}>
            <Pressable
              onPress={open}
              accessibilityRole="button"
              accessibilityLabel={externalTrigger ? `Edit filters, ${spoken}` : spoken}
              className="min-h-11 min-w-0 flex-1 justify-center active:opacity-70"
            >
              <Text className="text-sm font-semibold text-red-300" numberOfLines={2}>
                {activeLabels.join(" · ")}
                {search && resultLabel ? (
                  <Text className="font-normal text-text-secondary"> · {resultLabel}</Text>
                ) : null}
              </Text>
            </Pressable>
            {externalTrigger && resultLabel ? (
              <Text className="text-sm text-text-secondary">{resultLabel}</Text>
            ) : null}
            <ClearFilterChip label="Clear" onPress={reset} />
          </View>
        ) : null}
        <Sheet visible={visible} onClose={close} size="tall" label="Filters">
          <SheetHeader
            title="Filters"
            onClose={close}
            closeLabel="Close filters"
            actionLabel={hasActiveFilters ? "Reset" : undefined}
            onAction={reset}
          />
          <SheetScrollView className="flex-1" contentContainerClassName="p-dialog-gutter">
            <View className="overflow-hidden rounded-[20px] bg-bg-base">
              {available.map((section, index) => {
                const expanded = openSheet === section.key;
                const status = section.key === "status";
                const canClearStatus = status && !!statusLabel && !!onClearStatuses;
                const summary = expanded && section.key === "year" ? yearPreview ?? selectedYear : section.label;
                return (
                  <View key={section.key} className={index ? "border-t border-white/10" : ""}>
                    <View className="relative">
                      <Pressable
                        accessibilityRole="button"
                        aria-expanded={expanded}
                        accessibilityState={{ expanded }}
                        onPress={() => {
                          if (openSheet === "year") {
                            wheel.current?.finish();
                            setYearPreview(null);
                          }
                          setOpenSheet(expanded ? null : section.key);
                        }}
                        className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-white/5"
                      >
                        <Text className="text-base font-semibold text-white">{section.title}</Text>
                        <Text numberOfLines={1} className="flex-1 text-right text-sm text-text-secondary">
                          {expanded && section.key === "genres" && summary ? "" : summary || "Any"}
                        </Text>
                        {canClearStatus ? <View className="w-11" /> : null}
                        <DisclosureChevron expanded={expanded} />
                      </Pressable>
                      {canClearStatus ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Clear status"
                          onPress={onClearStatuses}
                          className="absolute inset-y-0 right-12 min-h-11 w-11 items-center justify-center"
                        >
                          <Text className="text-sm font-semibold text-red-400">Clear</Text>
                        </Pressable>
                      ) : null}
                    </View>
                    {expanded && status ? (
                      <View className="pb-2">
                        {statuses.map(({ value, label, count }) => {
                          const checked = selectedStatuses.includes(value);
                          return (
                            <Pressable
                              key={value}
                              accessibilityRole={singleStatus ? "radio" : "checkbox"}
                              {...selectionKeys}
                              accessibilityLabel={count == null ? label : label + ", " + count + (count === 1 ? " title" : " titles")}
                              aria-checked={checked}
                              accessibilityState={{ checked }}
                              onPress={() => {
                                selectionFeedback();
                                onToggleStatus?.(value);
                              }}
                              className={`min-h-12 flex-row items-center gap-2.5 border-t border-white/[0.06] px-4 active:bg-white/10 ${checked ? "bg-primary/[0.12]" : ""}`}
                              style={{ opacity: count === 0 && !checked ? 0.65 : 1 }}
                            >
                              <FilterCheckbox checked={checked} single={singleStatus} />
                              <Text className={`flex-1 text-[15px] font-medium ${checked ? "text-zinc-50" : "text-zinc-300"}`}>{label}</Text>
                              {count != null ? <Text className="text-right text-[13px] tabular-nums text-zinc-400">{count}</Text> : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : expanded && section.key === "genres" ? (
                      <View className="px-3 pb-3">
                        <TileGrid columns={width < 360 || fontScale > 1.25 ? 1 : 2}>
                          {genres.map((option) => (
                            <OptionTile key={option.value} label={option.label}
                              selected={selectedGenres.includes(option.value)} onPress={() => onToggleGenre(option.value)} />
                          ))}
                        </TileGrid>
                      </View>
                    ) : expanded && section.key === "year" ? (
                      <View className="pb-3">{yearPicker(false)}</View>
                    ) : expanded && section.key === "rating" ? (
                      <View className="px-4 pb-3">{ratingPicker}</View>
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
      <View className="flex-row items-center justify-end gap-2">
        {hasActiveFilters ? <ClearFilterChip label="Clear all" onPress={reset} /> : null}
        {genres.length > 0 ? (
          <DropdownFilterChip
            className="min-w-0 shrink"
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
        <DropdownFilterChip
          label={selectedYear || "Year"}
          active={Boolean(selectedYear)}
          open={openSheet === "year"}
          onPress={() => setOpenSheet("year")}
          onClear={() => onSelectYear("")}
          clearAccessibilityLabel="Clear year filter"
        />
        <DropdownFilterChip
          label={selectedRating ? ratingLabel(selectedRating) : "Rating"}
          accessibilityLabel={selectedRating ? spokenRating(selectedRating) : "Rating"}
          active={Boolean(selectedRating)}
          open={openSheet === "rating"}
          onPress={() => setOpenSheet("rating")}
          onClear={() => selectRating(null)}
          clearAccessibilityLabel="Clear rating filter"
        />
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

      <Sheet visible={openSheet === "year"} onClose={close} label="Release year" maxWidth={360}>
        <SheetHeader title="Release year" detail={(yearPreview ?? selectedYear) || "Any"} actionLabel="Done" onAction={close} />
        <View className="pb-dialog-gutter">{yearPicker(true)}</View>
      </Sheet>

      <Sheet visible={openSheet === "rating"} onClose={close} label="Rating" maxWidth={420}>
        <SheetHeader title="Rating" actionLabel="Done" onAction={close} />
        <View className="px-dialog-gutter pb-dialog-gutter">{ratingPicker}</View>
      </Sheet>
    </View>
  );
}

function OptionTile({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      {...selectionKeys}
      aria-checked={selected}
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      className={`min-h-12 flex-row items-center justify-between gap-1 rounded-[14px] px-2.5 py-2 active:opacity-70 ${selected ? "" : "bg-white/[0.07]"}`}
    >
      {selected ? <SelectionFill radius={14} /> : null}
      <View className="min-w-0 shrink flex-row items-center gap-1.5">
        <Text
          numberOfLines={2}
          className={`shrink text-[14px] ${selected ? "font-semibold text-white" : "font-medium text-zinc-200"}`}
        >
          {label}
        </Text>
      </View>
      {selected ? <CheckGlyph color="#fff" /> : null}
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

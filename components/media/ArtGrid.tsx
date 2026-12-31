import { useEffect, useState, type ReactNode } from "react";
import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { LOGO_GREY } from "@/components/media/ArtPicture";
import { ImageTrouble, MediaImage, useImageRetry } from "@/components/media/MediaImage";
import type { ArtSession } from "@/components/media/ArtViewer";
import { gridAspect, justifyRow, type ArtRow } from "@/lib/media/layout";
import { artCaption, gridUrl } from "@/lib/media/select";
import type { ArtImage } from "@/lib/media/types";

export const GRID_GAP = 8;

/** Measures the width there is. Until it has, it goes by the window, so the first paint is already right on a phone. */
export function useGridWidth() {
  const window = useWindowDimensions().width;
  const [measured, setMeasured] = useState(0);
  return {
    width: measured || (window >= 1024 ? Math.min(window - 180, 860) : window - 32),
    onLayout: (event: { nativeEvent: { layout: { width: number } } }) => {
      const next = Math.floor(event.nativeEvent.layout.width);
      if (next > 0) setMeasured(next);
    },
  };
}

export function ShowAllButton({ count, open, onPress }: { count: number; open: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className="mt-2 min-h-11 items-center justify-center rounded-[13px] border border-border-default bg-bg-surface px-4 hover:bg-bg-elevated active:opacity-75"
      style={{ borderCurve: "continuous" }}
    >
      <Text className="text-[13px] font-title text-zinc-200">{open ? "Show less" : `Show all ${count}`}</Text>
    </Pressable>
  );
}

/** Rows that begin folded up, so what is under the tab stays within reach. */
export function FoldedRows<T>({
  rows,
  limit,
  count,
  children,
}: {
  rows: T[];
  limit: number;
  count: number;
  children: (row: T, index: number) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const folds = rows.length > limit;
  return (
    <View style={{ gap: GRID_GAP }}>
      {(open || !folds ? rows : rows.slice(0, limit)).map(children)}
      {folds ? <ShowAllButton count={count} open={open} onPress={() => setOpen((now) => !now)} /> : null}
    </View>
  );
}

function ArtTile({
  item,
  width,
  height,
  place,
  desktop,
  onPress,
}: {
  item: ArtImage;
  width: number;
  height: number;
  place: string;
  desktop: boolean;
  onPress: (origin: unknown) => void;
}) {
  const logo = item.kind === "logo";
  const { attempt, failed, fail, retry } = useImageRetry();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${artCaption(item)}, ${place}`}
      accessibilityHint={failed ? "Tries to load the image again" : "Opens full screen"}
      onPress={(event) => (failed ? retry() : onPress(event.currentTarget))}
      className={`overflow-hidden rounded-[13px] border bg-bg-surface hover:border-white/25 active:opacity-85 ${logo ? "border-white/[0.14]" : "border-white/[0.07]"}`}
      style={{ width, height, borderCurve: "continuous", ...(logo ? { backgroundColor: LOGO_GREY } : null) }}
    >
      {failed ? (
        <ImageTrouble small />
      ) : (
        <MediaImage
          key={attempt}
          urls={[gridUrl(item, desktop)]}
          onFail={fail}
          resizeMode={logo ? "contain" : "cover"}
          style={logo ? styles.logo : StyleSheet.absoluteFill}
        />
      )}
      {item.tag ? (
        <View pointerEvents="none" className="absolute bottom-[7px] left-[7px] rounded-[7px] border border-white/[0.14] bg-black/70 px-[7px] py-[3px]">
          <Text maxFontSizeMultiplier={1.4} className="text-[11px] font-title text-zinc-50">{item.tag}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** The banner and cover from AniList come without their size. */
function useMeasured(items: ArtImage[]) {
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const unknown = items.filter((item) => item.url).map((item) => item.url!).join("\n");
  useEffect(() => {
    let gone = false;
    for (const url of unknown ? unknown.split("\n") : []) {
      Image.getSize(
        url,
        (width, height) => {
          if (!gone && width > 0 && height > 0) setSizes((now) => ({ ...now, [url]: { width, height } }));
        },
        () => {}
      );
    }
    return () => {
      gone = true;
    };
  }, [unknown]);
  return (item: ArtImage): ArtImage => {
    const size = item.url ? sizes[item.url] : undefined;
    return size ? { ...item, ...size, aspect: size.width / size.height } : item;
  };
}

/** Pictures in rows. Any of them opens the viewer with all of them. */
export function ArtGrid({
  rows,
  limit,
  desktop,
  onOpen,
}: {
  rows: ArtRow[];
  limit: number;
  desktop: boolean;
  onOpen: (session: ArtSession) => void;
}) {
  const { width, onLayout } = useGridWidth();
  const measured = useMeasured(rows.flatMap((row) => row.items));
  const known = rows.map((row) => ({ ...row, items: row.items.map(measured) }));
  const all = known.flatMap((row) => row.items);
  const starts: number[] = [];
  known.reduce((sum, row, at) => {
    starts[at] = sum;
    return sum + row.items.length;
  }, 0);

  return (
    <View onLayout={onLayout}>
      <FoldedRows rows={known} limit={limit} count={all.length}>
        {(row, at) => {
          const { height, widths } = justifyRow(row.items.map(gridAspect), row.columns, width, GRID_GAP);
          return (
            <View key={row.items[0].id} className="flex-row" style={{ gap: GRID_GAP }}>
              {row.items.map((item, column) => (
                <ArtTile
                  key={item.id}
                  item={item}
                  width={widths[column]}
                  height={height}
                  place={`${starts[at] + column + 1} of ${all.length}`}
                  desktop={desktop}
                  onPress={(origin) => onOpen({ items: all, index: starts[at] + column, origin })}
                />
              ))}
            </View>
          );
        }}
      </FoldedRows>
    </View>
  );
}

const styles = StyleSheet.create({
  logo: { position: "absolute", left: "10%", right: "10%", top: "16%", bottom: "16%" },
});

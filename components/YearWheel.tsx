import { useCallback, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { selectionFeedback } from "@/lib/feedback";
import { getYearOptions } from "@/lib/filters";

export const ROW = 44;
export const INSET = ROW * 2;
export const YEARS = [{ label: "Any", value: "" }, ...getYearOptions()];
export const clampIndex = (i: number) => Math.max(0, Math.min(YEARS.length - 1, Math.round(i)));

export type YearWheelHandle = { finish: () => void };
export type YearWheelProps = {
  value: string;
  onPreview: (year: string) => void;
  onChange: (year: string) => void;
  onDone: () => void;
  desktop?: boolean;
};

// A sheet can keep its children mounted during dismissal. Freeze the choice at
// close so late momentum events cannot overwrite it during that animation.
export function useYearWheel(
  { value, onPreview, onChange }: YearWheelProps,
  ref: Ref<YearWheelHandle>,
  jump: (index: number) => void,
) {
  const selected = clampIndex(YEARS.findIndex((year) => year.value === value));
  const center = useRef(selected);
  const committed = useRef(selected);
  const target = useRef<number | null>(null);
  const closed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const callbacks = useRef({ onPreview, onChange });
  callbacks.current = { onPreview, onChange };

  const preview = useCallback((index: number) => {
    if (closed.current || index === center.current) return;
    center.current = index;
    selectionFeedback();
    callbacks.current.onPreview(YEARS[index].value);
  }, []);
  const settle = useCallback(() => {
    clearTimeout(timer.current);
    if (closed.current) return;
    const index = target.current ?? center.current;
    target.current = null;
    preview(index);
    if (committed.current !== index) {
      committed.current = index;
      callbacks.current.onChange(YEARS[index].value);
    }
  }, [preview]);
  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(settle, 120);
  }, [settle]);
  const finish = useCallback(() => {
    settle();
    closed.current = true;
  }, [settle]);
  useImperativeHandle(ref, () => ({ finish }), [finish]);
  useLayoutEffect(() => {
    closed.current = false;
    return finish;
  }, [finish]);
  useLayoutEffect(() => {
    if (selected === committed.current) return;
    clearTimeout(timer.current);
    target.current = null;
    center.current = committed.current = selected;
    jump(selected);
  }, [jump, selected]);

  return { selected, center, target, preview, settle, schedule, timer };
}

export function YearWheelFrame({ children, desktop }: { children: ReactNode; desktop?: boolean }) {
  const surface = desktop ? "#18181b" : "#09090b";
  const clear = desktop ? "rgba(24,24,27,0)" : "rgba(9,9,11,0)";
  return (
    <View style={{ alignSelf: "center", width: 232, maxWidth: "100%", height: 5 * ROW, overflow: "hidden" }}>
      <View
        pointerEvents="none"
        className="absolute inset-x-0 rounded-[12px] border border-white/[0.08] bg-white/[0.07]"
        style={{ top: INSET, height: ROW }}
      />
      {children}
      <LinearGradient pointerEvents="none" colors={[surface, clear]}
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: ROW }} />
      <LinearGradient pointerEvents="none" colors={[clear, surface]}
        style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: ROW }} />
    </View>
  );
}

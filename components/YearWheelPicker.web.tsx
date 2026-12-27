import { forwardRef, useCallback, useId, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "react-native-reanimated";
import { clampIndex, INSET, ROW, YEARS, useYearWheel, YearWheelFrame, type YearWheelHandle, type YearWheelProps } from "./YearWheel";

export const YearWheelPicker = forwardRef<YearWheelHandle, YearWheelProps>(function YearWheelPicker(props, ref) {
  const reduce = useReducedMotion();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const jump = useCallback((index: number) => {
    if (list.current) list.current.scrollTop = index * ROW;
  }, []);
  const { selected, center, target, preview, settle, schedule, timer } = useYearWheel(props, ref, jump);
  const initial = useRef(selected);

  // Only touch the visible rows during a scroll, without re-rendering per pixel.
  const paint = useCallback((node: HTMLDivElement) => {
    const offset = node.scrollTop / ROW;
    for (let i = Math.max(0, Math.floor(offset) - 2); i <= Math.min(YEARS.length - 1, Math.ceil(offset) + 2); i++) {
      const row = node.children[i] as HTMLDivElement;
      const distance = Math.min(2, Math.abs(offset - i));
      const near = Math.min(1, distance);
      const far = distance - near;
      row.style.opacity = String(1 - 0.35 * distance);
      const angle = Math.sign(offset - i) * (near * 18 + far * 17);
      row.style.transform = reduce ? "none" :
        `perspective(500px) rotateX(${angle}deg) scale(${1 - near * 0.08 - far * 0.1})`;
    }
  }, [reduce]);
  useLayoutEffect(() => {
    jump(initial.current);
  }, [jump]);
  useLayoutEffect(() => {
    const node = list.current!;
    paint(node);
    const end = () => {
      if (drag.current || (target.current != null && Math.abs(node.scrollTop - target.current * ROW) > 1)) return;
      preview(clampIndex(node.scrollTop / ROW));
      settle();
    };
    node.addEventListener("scrollend", end);
    return () => node.removeEventListener("scrollend", end);
  }, [paint, preview, settle, target]);

  const interrupt = () => {
    target.current = null;
    clearTimeout(timer.current);
  };
  const pick = (index: number) => {
    target.current = clampIndex(index);
    list.current?.scrollTo({ top: target.current * ROW, behavior: reduce ? "instant" : "smooth" });
    schedule();
  };
  const active = center.current;
  return (
    <YearWheelFrame desktop={props.desktop}>
      <div
        ref={list}
        data-vaul-no-drag=""
        role="listbox"
        aria-label="Release year"
        aria-activedescendant={id + active}
        tabIndex={0}
        style={{
          height: 5 * ROW, boxSizing: "border-box", overflowY: "auto", overscrollBehaviorY: "contain",
          scrollSnapType: "y mandatory", scrollbarWidth: "none", paddingBlock: INSET, userSelect: "none",
          touchAction: "pan-y", cursor: "grab", outlineOffset: -2,
        }}
        onScroll={({ currentTarget }) => {
          paint(currentTarget);
          preview(clampIndex(currentTarget.scrollTop / ROW));
          if (!drag.current) schedule();
        }}
        onWheel={interrupt}
        onKeyDown={(event) => {
          const from = target.current ?? center.current;
          const keys: Record<string, number> = {
            ArrowUp: from - 1, ArrowDown: from + 1, PageUp: from - 10, PageDown: from + 10,
            Home: 0, End: YEARS.length - 1,
          };
          if (event.key === "Enter") {
            event.preventDefault();
            props.onDone();
          } else if (event.key in keys) {
            event.preventDefault();
            pick(keys[event.key]);
          }
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          interrupt();
          suppressClick.current = false;
          if (event.pointerType === "touch") return;
          drag.current = { id: event.pointerId, start: event.clientY, top: event.currentTarget.scrollTop, moved: false };
        }}
        onPointerMove={(event) => {
          const d = drag.current;
          if (!d || d.id !== event.pointerId) return;
          const dy = event.clientY - d.start;
          if (!d.moved && Math.abs(dy) < 4) return;
          d.moved = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.style.scrollSnapType = "none";
          event.currentTarget.scrollTop = d.top - dy;
        }}
        onPointerUp={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          suppressClick.current = drag.current.moved;
          drag.current = null;
          if (suppressClick.current) {
            const index = clampIndex(event.currentTarget.scrollTop / ROW);
            event.currentTarget.style.scrollSnapType = "y mandatory";
            pick(index);
          }
        }}
        onPointerCancel={(event) => {
          drag.current = null;
          event.currentTarget.style.scrollSnapType = "y mandatory";
          schedule();
        }}
      >
        {YEARS.map(({ label, value }, i) => (
          <div
            key={value}
            id={id + i}
            role="option"
            aria-selected={active === i}
            onClick={() => { if (!suppressClick.current) pick(i); }}
            style={{
              height: ROW, lineHeight: ROW + "px", textAlign: "center", color: "#fafafa", fontSize: 20,
              fontWeight: 500, fontVariantNumeric: "tabular-nums", scrollSnapAlign: "center",
            }}
          >{label}</div>
        ))}
      </div>
    </YearWheelFrame>
  );
});

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";
import { moveClip, trimWindow, type Range } from "../lib/trim.ts";

type Part = "start" | "end" | "both";

interface TrimBarProps {
  range: Range;
  duration: number;
  locked: boolean;
  /** The time to mark on the bar, read every frame. */
  getPlayhead: () => number;
  /** `at` is the time of the edge that moved, to show that frame. */
  onChange: (range: Range, at: number) => void;
  /** `at` is the time of the edge that was grabbed. */
  onDragStart: (at: number) => void;
  onDragEnd: () => void;
}

const KEY_STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -10,
  PageUp: 10,
};

/** The clip on a stretch of the video, with an edge to drag at each end; the middle moves it all. */
export default function TrimBar({
  range,
  duration,
  locked,
  getPlayhead,
  onChange,
  onDragStart,
  onDragEnd,
}: TrimBarProps) {
  const track = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  // The visible stretch stays still during a drag, and follows the clip again afterwards.
  const [drag, setDrag] = useState<{
    part: Part;
    x: number;
    from: Range;
    view: Range;
  } | null>(null);
  const view = drag?.view ?? trimWindow(range, duration);
  const percent = (time: number) => ((time - view.start) / (view.end - view.start)) * 100;
  const limits = { start: 0, end: Number.isFinite(duration) ? duration : Infinity };

  const playhead = useRef({ view, getPlayhead });
  useEffect(() => {
    playhead.current = { view, getPlayhead };
  });
  useEffect(() => {
    let frame = requestAnimationFrame(function draw() {
      const { view: shown, getPlayhead: read } = playhead.current;
      const at = (read() - shown.start) / (shown.end - shown.start);
      if (line.current) {
        line.current.hidden = !(at >= 0 && at <= 1);
        line.current.style.left = `${at * 100}%`;
      }
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  function apply(next: Range, part: Part) {
    if (next.start === range.start && next.end === range.end) return;
    onChange(next, part === "end" ? next.end : next.start);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>, part: Part) {
    if (locked || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    if (part !== "both") event.currentTarget.focus({ focusVisible: false });
    setDrag({ part, x: event.clientX, from: range, view });
    onDragStart(part === "end" ? range.end : range.start);
  }

  function handlePointerMove(event: ReactPointerEvent) {
    if (locked || !drag || !track.current) return;
    const seconds =
      ((event.clientX - drag.x) / track.current.clientWidth) * (drag.view.end - drag.view.start);
    apply(moveClip(drag.from, drag.part, seconds, drag.view), drag.part);
  }

  function handleDragEnd() {
    if (!drag) return;
    setDrag(null);
    onDragEnd();
  }

  function handleKeyDown(event: KeyboardEvent, part: "start" | "end") {
    const step = KEY_STEPS[event.key];
    if (!step || locked) return;
    event.preventDefault();
    apply(moveClip(range, part, step, limits), part);
  }

  const pointer = (part: Part) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => handlePointerDown(event, part),
    onPointerMove: handlePointerMove,
    onLostPointerCapture: handleDragEnd,
  });
  const handle = (part: "start" | "end") => ({
    className: `trim-handle trim-${part}`,
    role: "slider",
    tabIndex: 0,
    "aria-label": part === "start" ? STRINGS.panel.trimStart : STRINGS.panel.trimEnd,
    "aria-valuenow": range[part],
    "aria-valuemin": part === "start" ? 0 : range.start + 1,
    "aria-valuemax":
      part === "start"
        ? range.end - 1
        : Number.isFinite(duration)
          ? Math.floor(duration)
          : undefined,
    "aria-valuetext": formatTime(range[part]),
    "aria-disabled": locked,
    style: { left: `${percent(range[part])}%` },
    onKeyDown: (event: KeyboardEvent) => handleKeyDown(event, part),
    ...pointer(part),
  });

  return (
    <div className="trim">
      <div ref={track} className="trim-track" data-locked={locked || undefined}>
        <div
          className="trim-range"
          style={{
            left: `${percent(range.start)}%`,
            width: `${percent(range.end) - percent(range.start)}%`,
          }}
          {...pointer("both")}
        />
        <div {...handle("start")} />
        <div {...handle("end")} />
        <div ref={line} className="trim-playhead" hidden />
      </div>
    </div>
  );
}

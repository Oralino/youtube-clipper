import { useRef, type CSSProperties } from "react";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";

interface PreviewSeekProps {
  /** Seconds into the clip. */
  position: number;
  length: number;
  /** Nothing is loaded yet, or a recording is using the preview's player. */
  locked: boolean;
  /** `held`: the thumb is still being dragged. */
  onSeek: (position: number, held: boolean) => void;
}

/** Slider under the preview (PreviewPane) to go through the clip. The clip itself is changed with TrimBar. */
export default function PreviewSeek({ position, length, locked, onSeek }: PreviewSeekProps) {
  const held = useRef(false);
  const value = Math.min(position, length);
  const release = (input: HTMLInputElement) => {
    if (!held.current) return;
    held.current = false;
    if (!locked) onSeek(Number(input.value), false);
  };
  return (
    <input
      type="range"
      className="slider seek-slider"
      min={0}
      max={length}
      step={0.1}
      value={value}
      aria-label={STRINGS.panel.previewPosition}
      aria-valuetext={`${formatTime(Math.floor(value))} / ${formatTime(length)}`}
      aria-disabled={locked}
      style={{ "--value": `${(value / length) * 100}%` } as CSSProperties}
      onPointerDown={() => (held.current = true)}
      onPointerUp={(event) => release(event.currentTarget)}
      onPointerCancel={(event) => release(event.currentTarget)}
      onBlur={(event) => release(event.currentTarget)}
      onChange={(event) => {
        if (!locked) onSeek(Number(event.target.value), held.current);
      }}
      onKeyDown={(event) => {
        // A tenth of a second, the slider's own step, is too little to notice.
        const step = SEEK_KEYS[event.key];
        if (!step) return;
        event.preventDefault();
        if (!locked) onSeek(Math.max(0, Math.min(value + step, length)), false);
      }}
    />
  );
}

const SEEK_KEYS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -5,
  PageUp: 5,
};

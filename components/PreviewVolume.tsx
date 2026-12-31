import type { CSSProperties } from "react";
import { STRINGS } from "../lib/strings.ts";
import Icon from "./Icon.tsx";

interface PreviewVolumeProps {
  /** 0 to 1. */
  volume: number;
  muted: boolean;
  /** A recording is using the preview's player, which has to stay silent. */
  locked: boolean;
  onChange: (sound: { volume: number; muted: boolean }) => void;
}

// What unmuting gives when the slider was dragged all the way down.
const AUDIBLE = 0.5;

/** Mute button and slider under the preview (PreviewPane). Only the preview's sound, never the saved clip's. */
export default function PreviewVolume({ volume, muted, locked, onChange }: PreviewVolumeProps) {
  const silent = muted || volume === 0;
  const percent = silent ? 0 : Math.round(volume * 100);
  return (
    <div className="preview-volume">
      <button
        type="button"
        className="icon-button"
        aria-disabled={locked}
        aria-label={silent ? STRINGS.panel.previewUnmute : STRINGS.panel.previewMute}
        onClick={() => {
          if (!locked) onChange({ volume: volume || AUDIBLE, muted: !silent });
        }}
      >
        <Icon name={silent ? "muted" : "volume"} size={24} />
      </button>
      <input
        type="range"
        className="volume-slider"
        min={0}
        max={100}
        step={5}
        value={percent}
        aria-label={STRINGS.panel.previewVolume}
        aria-valuetext={`${percent}%`}
        aria-disabled={locked}
        style={{ "--volume": `${percent}%` } as CSSProperties}
        onChange={(event) => {
          const next = Number(event.target.value) / 100;
          // At 0 the last volume is kept, so the button brings it back.
          if (!locked)
            onChange(next === 0 ? { volume, muted: true } : { volume: next, muted: false });
        }}
      />
    </div>
  );
}

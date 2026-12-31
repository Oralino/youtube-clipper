import type { CopyCodec } from "../lib/streamCapture.ts";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";
import Icon from "./Icon.tsx";
import type { SaveStatus } from "./useClipRecorder.ts";

interface SaveVideoProps {
  status: SaveStatus;
  /** False until the start and end form a valid range. */
  available: boolean;
  /** The clip's length in seconds, or null until the range is valid. */
  length: number | null;
  /** The size being upscaled to, or null. */
  upscale: number | null;
  /** Codec when YouTube's stream can be copied directly, or null when the clip will be recorded. */
  copyCodec: CopyCodec | null;
  /** Saving in the panel's own player, so the page's video is free to use. */
  ownPlayer: boolean;
  onSave: () => void;
  onStop: () => void;
}

/** Whether a save is running, in any of its steps; the panel's fields are locked then. */
export function isSaving({ state }: SaveStatus): boolean {
  return state === "preparing" || state === "saving" || state === "converting";
}

/**
 * Save button, progress indicator and status/time note at the bottom of ClipPanel.
 * Its note says copy or recording: by `copyCodec` before a save, by `status.copying` during one.
 */
export default function SaveVideo({
  status,
  available,
  length,
  upscale,
  copyCodec,
  ownPlayer,
  onSave,
  onStop,
}: SaveVideoProps) {
  const saving = isSaving(status);
  const inactive = !available && !saving;
  const noteId = saving ? "clip-save-saving-note" : "clip-save-idle-note";
  const describedBy = status.state === "failed" ? `clip-save-error ${noteId}` : noteId;

  const button = saving
    ? { icon: "stop" as const, label: STRINGS.save.stop }
    : status.state === "saved"
      ? { icon: "check" as const, label: STRINGS.save.saved }
      : { icon: "download" as const, label: STRINGS.save.button };

  const progress =
    status.state === "preparing"
      ? { text: STRINGS.save.preparing, fraction: 0 }
      : status.state === "saving"
        ? {
            text: status.ad
              ? STRINGS.save.waitingForAd
              : status.copying
                ? STRINGS.save.copying(Math.floor(status.progress * 100))
                : STRINGS.save.progress(formatTime(status.elapsed), formatTime(status.total)),
            fraction: status.progress,
          }
        : status.state === "converting"
          ? {
              text:
                upscale === null
                  ? STRINGS.save.converting(Math.floor(status.progress * 100))
                  : STRINGS.save.upscaling(upscale, Math.floor(status.progress * 100)),
              fraction: status.progress,
            }
          : null;
  // "Preparing" comes only after copying turned out not to work, so it's part of a recording.
  const copying = status.state === "saving" && status.copying;
  const waitingForAd = status.state === "saving" && status.ad;
  const savingNote =
    status.state === "converting"
      ? upscale === null
        ? STRINGS.save.convertingNote
        : STRINGS.save.upscalingNote
      : waitingForAd
        ? STRINGS.save.waitingForAdNote
        : copying
          ? STRINGS.save.savingNote
          : ownPlayer
            ? STRINGS.save.savingNoteRecord
            : STRINGS.save.savingNoteMain;
  const idleNote =
    copyCodec !== null
      ? upscale !== null
        ? STRINGS.save.timeNoteCopyUpscale
        : copyCodec === "avc1"
          ? STRINGS.save.timeNoteCopy
          : STRINGS.save.timeNoteCopyNonAvc
      : length === null
        ? STRINGS.save.timeNoteNoRange
        : (upscale === null ? STRINGS.save.timeNote : STRINGS.save.timeNoteUpscale)(
            formatTime(length),
          );

  function handleClick() {
    if (saving) onStop();
    else if (!inactive) onSave();
  }

  return (
    <div className="save">
      {/* Status goes above the button: the panel grows upwards, and the button mustn't move. */}
      {status.state === "failed" && (
        <p id="clip-save-error" className="field-error">
          {STRINGS.save.errors[status.reason]}
        </p>
      )}
      {progress && (
        <>
          <p className="progress-text">{progress.text}</p>
          <div className="progress" aria-hidden="true">
            <div className="progress-fill" style={{ transform: `scaleX(${progress.fraction})` }} />
          </div>
        </>
      )}
      <button
        type="button"
        className={saving ? "tonal" : "primary"}
        aria-disabled={inactive}
        aria-describedby={describedBy}
        onClick={handleClick}
      >
        <Icon name={button.icon} size={24} />
        {button.label}
      </button>
      <p id={noteId} className="note">
        {saving ? savingNote : idleNote}
      </p>
    </div>
  );
}

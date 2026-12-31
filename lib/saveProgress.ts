import type { CopyCodec } from "./streamCapture.ts";

export type CopyStage = "loading" | "encoding";

/**
 * How far a whole copy is (0 to 0.99), for one bar that keeps going from loading into encoding. Used by
 * useClipRecorder. `part` is how far the stage is. The shares are about the time each takes: upscaling encodes
 * every frame, a VP9 clip (above 1080p) has a slow start to encode, an H.264 one a quick one. It never says 100%,
 * because putting the file together comes after.
 */
export function copyProgress(
  stage: CopyStage,
  part: number,
  { codec, upscaled }: { codec: CopyCodec; upscaled: boolean },
): number {
  const loading = upscaled ? 0.2 : codec === "avc1" ? 0.8 : 0.5;
  const done = Math.min(Math.max(part, 0), 1);
  const whole = stage === "loading" ? done * loading : loading + done * (1 - loading);
  return Math.min(whole, 0.99);
}

// YouTube's player takes about as long to start as to load a clip: 3 to 9 seconds (2026-12-31).
const START_SHARE = 0.5;
const START_S = 4;

/**
 * How far loading is, for `copyProgress`. Nothing tells how far the player's start is, so until the first
 * data (`loaded`, from 0 to 1) comes in this goes by the time waited, slower and slower towards its share.
 */
export function loadingPart(waitedSeconds: number, loaded: number): number {
  if (loaded > 0) return START_SHARE + (1 - START_SHARE) * Math.min(loaded, 1);
  return START_SHARE * (1 - Math.exp(-Math.max(waitedSeconds, 0) / START_S));
}

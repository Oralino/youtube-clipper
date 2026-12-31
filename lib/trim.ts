export interface Range {
  start: number;
  end: number;
}

const DEFAULT_CLIP_S = 15;
const MIN_WINDOW_S = 30;

/** The clip a freshly opened panel starts with: the next 15 seconds, or the last 15 near the end. */
export function defaultRange(time: number, duration: number): Range {
  const now = Number.isFinite(time) ? Math.max(0, Math.floor(time)) : 0;
  if (Number.isFinite(duration)) {
    const last = Math.max(1, Math.floor(duration));
    const end = Math.min(now + DEFAULT_CLIP_S, last);
    return { start: Math.max(0, Math.min(now, end - DEFAULT_CLIP_S)), end };
  }
  // No known end (some live streams): only what has already played can be clipped.
  return { start: Math.max(0, now - DEFAULT_CLIP_S), end: Math.max(1, now) };
}

/**
 * The part of the video the trim bar shows. TrimBar draws only the stretch around the clip, so a pixel
 * stays a small step in long videos.
 */
export function trimWindow({ start, end }: Range, duration: number): Range {
  const limit = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const span = Math.min(limit, Math.max(MIN_WINDOW_S, (end - start) * 2.5));
  const from = Math.max(0, Math.min((start + end) / 2 - span / 2, limit - span));
  return { start: from, end: from + span };
}

/** Moves one edge (or the whole clip) to whole seconds, at least 1s long and inside `limits`. */
export function moveClip(
  range: Range,
  part: "start" | "end" | "both",
  delta: number,
  limits: Range,
): Range {
  const low = Math.ceil(limits.start);
  const high = Math.floor(limits.end);
  const clamp = (value: number, min: number, max: number) =>
    Math.max(min, Math.min(Math.round(value), max));
  if (part === "start") {
    return { start: clamp(range.start + delta, low, range.end - 1), end: range.end };
  }
  if (part === "end") {
    return { start: range.start, end: clamp(range.end + delta, range.start + 1, high) };
  }
  const length = range.end - range.start;
  const start = clamp(range.start + delta, low, Math.max(low, high - length));
  return { start, end: start + length };
}

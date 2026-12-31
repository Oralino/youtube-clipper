import { formatTime } from "./time.ts";

export interface RecordingType {
  mimeType: string;
  extension: "mp4" | "webm";
}

// MP4 (H.264/AAC) first: it plays everywhere, including iPhones. WebM is the fallback.
const PREFERRED_TYPES: RecordingType[] = [
  { mimeType: "video/mp4;codecs=avc1,mp4a.40.2", extension: "mp4" },
  { mimeType: "video/mp4", extension: "mp4" },
  { mimeType: "video/webm;codecs=vp9,opus", extension: "webm" },
  { mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
  { mimeType: "video/webm", extension: "webm" },
];

/** The best format this browser can record, or null if it can't record video at all. */
export function pickRecordingType(
  isSupported: (mimeType: string) => boolean,
): RecordingType | null {
  return PREFERRED_TYPES.find((type) => isSupported(type.mimeType)) ?? null;
}

// About 0.1 bits per pixel per frame keeps H.264 close to the source (~6 Mbps at 1080p30).
const BITS_PER_PIXEL = 0.1;
const MIN_VIDEO_BPS = 2_500_000;
const MAX_VIDEO_BPS = 40_000_000;
// YouTube's highest frame rate. Assumed while the real one is unknown: guessing 30 gave 60 fps videos
// half the bitrate they need, while guessing 60 only makes some files larger.
const MAX_FPS = 60;
export const AUDIO_BPS = 192_000;
// A recording that gets converted afterwards is held in memory; above this it gives up extra quality.
const MAX_INTERMEDIATE_BYTES = 500_000_000;

/**
 * A video bitrate that keeps the quality being played, instead of MediaRecorder's low default.
 * Used by useClipRecorder with the frame rate from FrameRateMeter, if it has one yet.
 */
export function videoBitrate(width: number, height: number, fps?: number): number {
  const frames = fps && Number.isFinite(fps) && fps > 0 ? Math.min(fps, MAX_FPS) : MAX_FPS;
  const bits = width * height * frames * BITS_PER_PIXEL;
  if (!Number.isFinite(bits) || bits <= 0) return MIN_VIDEO_BPS;
  return Math.round(Math.min(Math.max(bits, MIN_VIDEO_BPS), MAX_VIDEO_BPS));
}

/**
 * The bitrate for an upscaled clip: half the usual rate for the new size, since enlarging adds pixels but no
 * detail to spend it on, and never less than for the size it's made from.
 */
export function upscaledBitrate(
  from: { width: number; height: number },
  to: { width: number; height: number },
  fps?: number,
): number {
  const large = videoBitrate(to.width, to.height, fps);
  return Math.max(videoBitrate(from.width, from.height, fps), Math.round(large / 2));
}

/**
 * The bitrate for a WebM recording that convertToMp4 encodes again: twice the MP4's, so encoding twice
 * loses little. It's enough for 1080p60 even when a smaller size is playing, because "Auto" quality
 * can go up mid-clip and a recorder's bitrate can't. Long clips get less, to limit memory use.
 */
export function intermediateBitrate(mp4Bitrate: number, seconds: number): number {
  const wanted = 2 * Math.max(mp4Bitrate, videoBitrate(1920, 1080, MAX_FPS));
  const affordable = (MAX_INTERMEDIATE_BYTES * 8) / Math.max(seconds, 1);
  const bits = Math.max(Math.min(wanted, affordable), mp4Bitrate);
  return Math.round(Math.min(bits, MAX_VIDEO_BPS));
}

// Less playback than this gives an unsteady frame rate.
const MIN_MEASURED_S = 1;
// Samples come about 4 times a second, so a bigger step is a seek.
const MAX_SAMPLE_GAP_S = 1;

/**
 * Measures the playing video's frame rate from its decoded-frame counter. useClipRecorder feeds it on
 * `timeupdate`, because the captured track can't be trusted: Firefox reports no frame rate, and Chrome
 * reports 30 for a paused video whatever its real rate is.
 */
export class FrameRateMeter {
  private last: { time: number; frames: number } | null = null;
  private seconds = 0;
  private frames = 0;

  sample(time: number, totalFrames: number) {
    const last = this.last;
    this.last = { time, frames: totalFrames };
    if (!last) return;
    const seconds = time - last.time;
    const frames = totalFrames - last.frames;
    if (seconds <= 0 || seconds > MAX_SAMPLE_GAP_S || frames < 0) return;
    this.seconds += seconds;
    this.frames += frames;
  }

  /** Leaves out the jump of a seek, and the extra frames decoded for it. */
  skip() {
    this.last = null;
  }

  /** Starts over, when the quality (and maybe the frame rate) changes. */
  reset() {
    this.last = null;
    this.seconds = 0;
    this.frames = 0;
  }

  /** Frames per second, or undefined until enough has played. */
  get fps(): number | undefined {
    if (this.seconds < MIN_MEASURED_S || this.frames === 0) return undefined;
    return this.frames / this.seconds;
  }
}

/** Longest name kept, typed or automatic (the extension comes on top). */
export const MAX_NAME_LENGTH = 80;
// Device names Windows won't accept as file names, with or without an extension.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** The video's title from the tab title, without YouTube's suffix or the unread count like "(3) ". */
export function videoTitleFrom(documentTitle: string): string {
  // A title that really starts with "(2024) " loses it too; that's rare and only affects the name.
  return documentTitle.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/, "");
}

/** The automatic clip name, like "Me at the zoo (0.05-0.12)". Also the name field's placeholder. */
export function defaultClipName(title: string, start: number, end: number): string {
  const range = ` (${`${formatTime(start)}-${formatTime(end)}`.replaceAll(":", ".")})`;
  // Shorten the title rather than the range, so the whole name fits the cap and clips from the same
  // long-titled video still get different names.
  const shortTitle = safeName(title)
    .slice(0, MAX_NAME_LENGTH - range.length)
    .replace(/[. ]+$/, "");
  return `${shortTitle || "clip"}${range}`;
}

/**
 * The saved file's name: what the user typed if anything usable is left after cleaning it, otherwise
 * the automatic name. Safe on Windows, macOS and Linux; a typed ".mp4" or ".webm" isn't doubled.
 */
export function clipFileName(
  typedName: string,
  fallback: string,
  extension: RecordingType["extension"],
): string {
  const typed = safeName(typedName.replace(/\.(mp4|webm)\s*$/i, ""));
  return `${typed || safeName(fallback) || "clip"}.${extension}`;
}

function safeName(text: string): string {
  const name = text
    // Characters Windows forbids in file names, plus control characters.
    .replace(/[<>:"/\\|?*]|\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    // Windows also rejects names ending in a dot or space.
    .replace(/[. ]+$/, "");
  return WINDOWS_RESERVED.test(name) ? `_${name}` : name;
}

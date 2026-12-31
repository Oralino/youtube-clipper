import type { CopyCodec } from "./streamCapture.ts";

/** One entry of YouTube's quality menu: its internal name ("hd1080") and what users see ("1080p60"). */
export interface QualityOption {
  quality: string;
  label: string;
  /** Best SDR video codec YouTube offers for this quality, or null if unknown or unsupported. */
  codec: CopyCodec | null;
  /** The picture's size in that codec, or null if unknown. */
  size: { width: number; height: number } | null;
}

/** The parts used of an entry in YouTube's list of formats. */
export interface StreamFormat {
  quality?: string;
  mimeType?: string;
  width?: number;
  height?: number;
}

export interface QualityInfo {
  /** What this video offers, best first. */
  options: QualityOption[];
  /** The quality playing now, whether picked or chosen by Auto. */
  current: string;
}

// H.264 plays everywhere. VP9 before AV1, which YouTube's player often won't use (Chrome never got it above
// 1080p, 2026-12-30).
const CODEC_RANK: Record<CopyCodec, number> = { avc1: 0, vp9: 1, av01: 2 };

/**
 * Extracts a copyable SDR video codec from a format MIME type; used by `copyCodec`.
 * Ignores audio formats and HDR profiles (VP9 profile 2, non-8-bit AV1) that can't be copied cleanly.
 */
function parseCopyCodec(mimeType: string): CopyCodec | null {
  const trimmed = mimeType.trim();
  if (!/^video\//i.test(trimmed)) return null;
  const match = /;\s*codecs\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(trimmed);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) return null;
  for (const part of raw.split(",")) {
    const codec = part.trim().toLowerCase();
    if (codec === "avc1" || codec.startsWith("avc1.")) return "avc1";
    if (codec.startsWith("av01.")) {
      // av01.<profile>.<level><tier>.<bitDepth>...: only 8-bit SDR counts.
      if (codec.split(".")[3] === "08") return "av01";
      continue;
    }
    if (codec === "vp9" || codec === "vp9.0") return "vp9";
    if (codec.startsWith("vp09.")) {
      // vp09.<profile>.<level>.<bitDepth>...: profile 00 (8-bit SDR) only; 02 is HDR.
      const fields = codec.split(".");
      if (fields[1] === "00" && (!fields[3] || fields[3] === "08")) return "vp9";
    }
  }
  return null;
}

/**
 * Picks the best copyable SDR video codec YouTube offers for `quality` (avc1 > vp9 > av01).
 * Called by `entrypoints/player.content.ts` on `adaptiveFormats`; returns null when none match.
 */
export function copyCodec(formats: StreamFormat[], quality: string): CopyCodec | null {
  let best: CopyCodec | null = null;
  for (const format of formats) {
    if (!format || format.quality !== quality || typeof format.mimeType !== "string") continue;
    const found = parseCopyCodec(format.mimeType);
    if (!found) continue;
    if (best === null || CODEC_RANK[found] < CODEC_RANK[best]) {
      best = found;
      if (best === "avc1") return best;
    }
  }
  return best;
}

/**
 * The size of `quality` in `codec`, so copyToMp4 can tell that it got the right one. Asking the video itself
 * isn't enough: Firefox can report no size for a long time in a covered window (2160p, 2026-12-30).
 */
export function copySize(
  formats: StreamFormat[],
  quality: string,
  codec: CopyCodec | null,
): QualityOption["size"] {
  if (!codec) return null;
  const format = formats.find(
    (entry) => entry?.quality === quality && parseCopyCodec(entry.mimeType ?? "") === codec,
  );
  return format?.width && format.height ? { width: format.width, height: format.height } : null;
}

export function labelOf(info: QualityInfo | null, quality: string | null): string | null {
  return info?.options.find((option) => option.quality === quality)?.label ?? null;
}

/** The entry for `quality` in `info`, or null. */
export function optionOf(info: QualityInfo | null, quality: string | null): QualityOption | null {
  return info?.options.find((option) => option.quality === quality) ?? null;
}

/** The copyable codec for `quality` in `info`, or null if unknown or not copyable. */
export function codecOf(info: QualityInfo | null, quality: string | null): CopyCodec | null {
  return info?.options.find((option) => option.quality === quality)?.codec ?? null;
}

/** The "1080" of "1080p60", or null. For Shorts it's the width, as in YouTube's menu. */
export function linesOf(label: string | null): number | null {
  const match = /^(\d+)p/.exec(label ?? "");
  return match ? Number(match[1]) : null;
}

/** YouTube names the frame rate only when it's high: "1080p60" is 60, plain "1080p" is up to 30. */
export function fpsOf(label: string | null): number | undefined {
  const match = /^\d+p(\d{2})?/.exec(label ?? "");
  return match ? Number(match[1] ?? 30) : undefined;
}

const UPSCALE_LINES = [2160, 1440, 1080, 720];

/** The sizes worth upscaling to: only the ones above what's being saved. */
export function upscaleTargets(lines: number | null): number[] {
  return lines === null ? [] : UPSCALE_LINES.filter((target) => target > lines);
}

/** The recording's size scaled so `lines` becomes `target`, rounded to even numbers for H.264. */
export function upscaledSize(
  size: { width: number; height: number },
  lines: number,
  target: number,
): { width: number; height: number } {
  const even = (value: number) => Math.round((value * target) / lines / 2) * 2;
  return { width: even(size.width), height: even(size.height) };
}

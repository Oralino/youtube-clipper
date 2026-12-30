/** One entry of YouTube's quality menu: its internal name ("hd1080") and what users see ("1080p60"). */
export interface QualityOption {
  quality: string;
  label: string;
}

export interface QualityInfo {
  /** What this video offers, best first. */
  options: QualityOption[];
  /** The quality playing now, whether picked or chosen by Auto. */
  current: string;
}

export function labelOf(info: QualityInfo | null, quality: string | null): string | null {
  return info?.options.find((option) => option.quality === quality)?.label ?? null;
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

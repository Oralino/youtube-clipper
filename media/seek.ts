// A seek into loaded video takes well under a second.
const QUICK_MS = 1200;
// Fetching another part of the video, on a slow connection.
const LOAD_MS = 8000;
const EXACT_S = 0.05;
const CHECK_MS = 50;
// How far before a spot that won't load to try instead.
export const RUN_UP_S = 12;
const RUN_UPS_S = [RUN_UP_S, 3 * RUN_UP_S];

/** Resolves true once the current seek lands, or false after `timeout`. */
function landed(video: HTMLVideoElement, timeout: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (done: boolean) => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      resolve(done);
    };
    const onSeeked = () => finish(true);
    const timer = setTimeout(() => finish(!video.seeking), timeout);
    video.addEventListener("seeked", onSeeked);
  });
}

/** Whether the video has loaded `time` and what comes right after it. */
function hasLoaded(video: HTMLVideoElement, time: number): boolean {
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= time && video.buffered.end(i) >= time + 0.5) return true;
  }
  return false;
}

/**
 * Moves a paused video to `time`, for useClipRecorder's start. Two things can keep a plain seek from ever
 * landing (both seen on YouTube, 2026-12-30): after a quality change, YouTube never loads a spot just
 * before the part it has loaded, which is where a clip of what was just watched starts; and in a hidden
 * window it loads nothing for a paused video. So then the video plays from a bit earlier until the spot
 * is loaded, and goes to the exact time. `isCurrent` turns false when the save was stopped meanwhile.
 */
export async function seekPaused(
  video: HTMLVideoElement,
  time: number,
  isCurrent: () => boolean,
): Promise<boolean> {
  const ready = () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  if (Math.abs(video.currentTime - time) <= EXACT_S && ready()) return true;
  video.currentTime = time;
  if ((await landed(video, QUICK_MS)) && ready()) return true;

  for (const runUp of RUN_UPS_S) {
    if (!isCurrent()) return false;
    video.currentTime = Math.max(0, time - runUp);
    video.play().catch(() => {});
    const started = performance.now();
    while (isCurrent() && !hasLoaded(video, time) && performance.now() - started < LOAD_MS) {
      await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
    }
    video.pause();
    if (!isCurrent()) return false;
    video.currentTime = time;
    if ((await landed(video, QUICK_MS)) && ready()) return true;
  }
  return false;
}

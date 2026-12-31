import {
  CAPTURE_REPLY,
  CAPTURE_REQUEST,
  captureFrameName,
  type CaptureReply,
} from "../lib/captureMessages.ts";
import { COPY_FRAME_ID } from "../lib/playerMessages.ts";
import type { CapturedTrack, CopyCodec, CopyJob } from "../lib/streamCapture.ts";
import { STRINGS } from "../lib/strings.ts";
import { adShowing } from "./ad.ts";
import { showOnlyPlayer } from "./playerFrame.ts";
import { holdQuality, releaseQuality } from "./playerQuality.ts";

export interface StreamRequest {
  videoId: string;
  start: number;
  end: number;
  /** The video's length, to tell it from an ad. */
  duration: number;
  /** YouTube's name for the quality to copy, like "hd1080". */
  quality: string;
  codec: CopyCodec;
  /** The picture's size at that quality. */
  size: CopyJob["size"];
}

const CHECK_MS = 100;
// Nothing new loaded for this long: give up, so the clip can be recorded instead.
const STALL_MS = 12_000;
// On a slow connection a 4K clip comes in bursts, with pauses longer than that (12 Mbps, 2026-12-30).
const SLOW_STALL_MS = 30_000;
// The next stretch is asked for from this far before the end of the loaded one, so they join up.
const OVERLAP_S = 1;
// YouTube loads this much without being asked; less than that isn't worth a seek.
const MIN_STEP_S = 3;
// How long to go on loading when the data turns out not to be complete yet.
const COMPLETE_MS = 20_000;
const RETRY_MS = 500;
// Picture and sound rarely end together at the end of a video, so a clip that goes that far may lack this
// much of one of them. Only once waiting hasn't brought more.
const FRAME_GAP_S = 0.05;
const LAST_GAP_S = 0.5;
const LATE_DATA_MS = 2000;
const SAME_LENGTH_S = 2;
const MAX_RESTARTS = 6;
const REPLY_MS = 5000;
const QUICK_REPLY_MS = 1000;

/**
 * Loads start→end of a video in a player of its own and gives the data YouTube sent to `join`, which rejects
 * when that isn't the whole clip yet; returns what `join` does, with the player gone by then. Used by useClipRecorder before it tries recording. The player jumps ahead as soon
 * as a stretch is loaded, so this is much faster than playing. An ad is waited out, and seen in `slot` so
 * the user can skip it. Rejects if YouTube doesn't load the video. When `signal` stops it, the result no
 * longer matters.
 */
export async function copyStream<Result>(
  { videoId, start, end, duration, quality, codec, size }: StreamRequest,
  slot: HTMLElement | null,
  join: (job: CopyJob) => Promise<Result>,
  { onProgress, onAd }: { onProgress: (seconds: number) => void; onAd: () => void },
  signal: AbortSignal,
): Promise<Result | null> {
  const isStopped = () => signal.aborted;
  const frame = createFrame(videoId, start, codec, slot !== null);
  // YouTube's page focuses its player, which would take the keyboard from the panel.
  const focused = deepActiveElement();
  const keepFocus = () => {
    if (!inAd && deepActiveElement() === frame) focused?.focus({ preventScroll: true });
  };
  // At once when stopped, not when the wait in progress ends: by then a new save may have its own player.
  let cleaned = false;
  const cleanUp = () => {
    if (cleaned) return;
    cleaned = true;
    if (deepActiveElement() === frame) focused?.focus({ preventScroll: true });
    // Before the quality is given back, which would otherwise make this player load more.
    frame.remove();
    releaseQuality();
  };

  let changed = performance.now();
  let patience = STALL_MS;
  let inAd = false;
  let adTime = 0;
  /** Follows an ad in the player: it can be used then, and doesn't count as stalling while it plays. */
  const watchAd = (video: HTMLVideoElement): boolean => {
    const showing = adShowing(video);
    if (showing !== inAd) {
      inAd = showing;
      frame.inert = !showing;
      changed = performance.now();
      if (showing) onAd();
      else onProgress(0);
    }
    if (showing && video.currentTime !== adTime) {
      adTime = video.currentTime;
      changed = performance.now();
    }
    return showing;
  };
  const waitFor = async <Value>(check: () => Value | null | undefined | false) => {
    for (;;) {
      if (isStopped()) return null;
      showOnlyPlayer(frame);
      const value = check();
      keepFocus();
      if (value) return value;
      if (performance.now() - changed > patience) throw new Error("the video stopped loading");
      await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
    }
  };
  // Asked again each time: YouTube's page sometimes reloads itself, and the old video goes on as if nothing
  // happened, in its discarded page.
  const currentVideo = () =>
    frame.contentDocument?.querySelector<HTMLVideoElement>("#movie_player video") ?? null;
  // The length also tells an ad from the video, should YouTube not mark it.
  const isClipVideo = (video: HTMLVideoElement) =>
    video === currentVideo() &&
    !adShowing(video) &&
    Math.abs(video.duration - duration) < SAME_LENGTH_S;
  const findVideo = () => {
    const video = currentVideo();
    if (!video) return null;
    video.muted = true;
    if (watchAd(video) || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
    return isClipVideo(video) && video;
  };
  /** Gets start→end loaded: true once it is, "again" after an ad or a reload, null when stopped. */
  const load = (video: HTMLVideoElement): Promise<true | "again" | null> => {
    video.currentTime = start;
    void video.play().catch(() => {});
    changed = performance.now();
    patience = SLOW_STALL_MS;
    let loaded = start;
    let asked = start;
    return waitFor<true | "again">(() => {
      if (watchAd(video) || !isClipVideo(video)) return "again";
      const until = loadedUntil(video, asked);
      if (until > loaded) {
        loaded = until;
        changed = performance.now();
        onProgress(Math.min(loaded, end) - start);
      }
      if (loaded >= Math.min(end, video.duration - 0.1)) return true;
      if (loaded - asked > MIN_STEP_S + OVERLAP_S && !video.seeking) {
        asked = loaded - OVERLAP_S;
        video.currentTime = asked;
      }
      return false;
    });
  };

  signal.addEventListener("abort", cleanUp);
  (slot ?? document.body).append(frame);
  try {
    // Asked before anything else, so an ad isn't sat through for nothing.
    if (!(await waitFor(() => frame.contentDocument?.getElementById("movie_player")))) return null;
    await askTracks(frame, QUICK_REPLY_MS);

    // Again after every ad or reload: the player then has a new source, without what was loaded before.
    for (let restarts = 0; restarts <= MAX_RESTARTS; restarts++) {
      changed = performance.now();
      const video = await waitFor(findVideo);
      if (!video) return null;
      const isGone = () => isStopped() || !isClipVideo(video);
      if (!(await holdQuality(video, quality, true, isGone))) {
        if (isStopped()) return null;
        if (isGone()) continue;
        throw new Error(`the player didn't switch to ${quality} in ${codec}`);
      }
      const complete = await load(video);
      if (!complete) return null;
      if (complete === "again") continue;

      // The browser counts a piece as loaded while it's still coming in, and `join` can only use whole ones.
      const loadedAt = performance.now();
      const toTheEnd = end > video.duration - 1;
      while (isClipVideo(video)) {
        const tracks = await askTracks(frame, REPLY_MS);
        if (isStopped()) return null;
        // What came with an ad, or from another page, is never used.
        if (!isClipVideo(video)) break;
        try {
          if (!tracks) throw new Error("the player's data wasn't captured");
          const waited = performance.now() - loadedAt > LATE_DATA_MS;
          const endGap = toTheEnd && waited ? LAST_GAP_S : FRAME_GAP_S;
          return await join({ tracks, start, end, endGap, size });
        } catch (error) {
          if (isStopped()) return null;
          if (performance.now() - loadedAt > COMPLETE_MS) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        if (isStopped()) return null;
      }
    }
    throw new Error("ads or reloads kept interrupting the video");
  } finally {
    signal.removeEventListener("abort", cleanUp);
    cleanUp();
  }
}

/** A watch page that can't be used until an ad needs it. Without a slot it's behind the page, unseen. */
function createFrame(
  videoId: string,
  start: number,
  codec: CopyCodec,
  slotted: boolean,
): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.id = COPY_FRAME_ID;
  frame.name = captureFrameName(codec);
  frame.src = `/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(start)}s`;
  frame.allow = "autoplay";
  frame.title = STRINGS.panel.previewFrame;
  frame.inert = true;
  frame.style.cssText = slotted
    ? "display:block;width:100%;height:100%;border:0"
    : "position:fixed;left:0;top:0;width:480px;height:270px;border:0;opacity:0;pointer-events:none;z-index:-1";
  return frame;
}

/** The end of the loaded stretch that `time` is in, or `time` when it isn't loaded. */
function loadedUntil(video: HTMLVideoElement, time: number): number {
  for (let i = 0; i < video.buffered.length; i++) {
    // YouTube's first frame can come a little after the time asked for.
    if (video.buffered.start(i) <= time + 0.1 && video.buffered.end(i) > time) {
      return video.buffered.end(i);
    }
  }
  return time;
}

/**
 * Asks entrypoints/capture.content.ts in the frame for what the video now playing was given; null while
 * that's an ad, or when it can't be told.
 */
function askTracks(frame: HTMLIFrameElement, timeout: number): Promise<CapturedTrack[] | null> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
    const receive = (event: MessageEvent) => {
      const reply = event.data as CaptureReply | null;
      if (event.origin !== location.origin || reply?.type !== CAPTURE_REPLY) return;
      finish();
      resolve(reply.tracks);
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error("the capture script didn't answer"));
    }, timeout);
    window.addEventListener("message", receive);
    frame.contentDocument?.dispatchEvent(new CustomEvent(CAPTURE_REQUEST, { bubbles: true }));
  });
}

function deepActiveElement(): HTMLElement | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element as HTMLElement | null;
}

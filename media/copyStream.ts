import {
  CAPTURE_REPLY,
  CAPTURE_REQUEST,
  captureFrameName,
  type CaptureReply,
} from "../lib/captureMessages.ts";
import { COPY_FRAME_ID } from "../lib/playerMessages.ts";
import type { CapturedTrack, CopyCodec, CopyJob } from "../lib/streamCapture.ts";
import { adShowing } from "./ad.ts";
import { holdQuality, releaseQuality } from "./playerQuality.ts";

export interface StreamRequest {
  videoId: string;
  start: number;
  end: number;
  /** YouTube's name for the quality to copy, like "hd1080". */
  quality: string;
  codec: CopyCodec;
  /** The picture's size at that quality. */
  size: CopyJob["size"];
}

const CHECK_MS = 100;
// Nothing new loaded for this long: give up, so the clip can be recorded instead.
const STALL_MS = 12_000;
// The next stretch is asked for from this far before the end of the loaded one, so they join up.
const OVERLAP_S = 1;
// YouTube loads this much without being asked; less than that isn't worth a seek.
const MIN_STEP_S = 3;
// How long to go on loading when the data turns out not to be complete yet.
const COMPLETE_MS = 8000;
const RETRY_MS = 500;
const REPLY_MS = 5000;
const QUICK_REPLY_MS = 1000;

/**
 * Loads start→end of a video in a hidden player of its own and gives the data YouTube sent to `join`
 * (copyToMp4), whose file it returns. Used by useClipRecorder before it tries recording. The player jumps
 * ahead as soon as a stretch is loaded, so this is much faster than playing. Rejects if YouTube doesn't load
 * it (an ad, another format, a slow connection). When `signal` stops it, the result no longer matters.
 */
export async function copyStream(
  { videoId, start, end, quality, codec, size }: StreamRequest,
  join: (job: CopyJob) => Promise<Blob>,
  onProgress: (seconds: number) => void,
  signal: AbortSignal,
): Promise<Blob | null> {
  const isStopped = () => signal.aborted;
  const frame = createFrame(videoId, start, codec);
  // YouTube's page focuses its player, which would take the keyboard from the panel.
  const focused = deepActiveElement();
  const keepFocus = () => {
    if (document.activeElement === frame) focused?.focus({ preventScroll: true });
  };
  // At once when stopped, not when the wait in progress ends: by then a new save may have its own player.
  let cleaned = false;
  const cleanUp = () => {
    if (cleaned) return;
    cleaned = true;
    // Before the quality is given back, which would otherwise make this player load more.
    frame.remove();
    releaseQuality();
  };
  signal.addEventListener("abort", cleanUp);
  document.body.append(frame);
  try {
    let changed = performance.now();
    const waitFor = async <Value>(check: () => Value | null | undefined | false) => {
      for (;;) {
        if (isStopped()) return null;
        keepFocus();
        const value = check();
        if (value) return value;
        if (performance.now() - changed > STALL_MS) throw new Error("the video stopped loading");
        await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
      }
    };
    const findVideo = () => {
      const video = frame.contentDocument?.querySelector<HTMLVideoElement>("#movie_player video");
      if (!video) return null;
      video.muted = true;
      return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !adShowing(video) && video;
    };

    const video = await waitFor(findVideo);
    if (!video) return null;
    // Missing in a tab that was open before the extension was installed or updated, until it's reloaded.
    await takeTracks(frame, QUICK_REPLY_MS);
    if (isStopped()) return null;
    if (!(await holdQuality(video, quality, true, isStopped))) {
      if (isStopped()) return null;
      throw new Error(`the player didn't switch to ${quality} in ${codec}`);
    }
    video.currentTime = start;
    void video.play().catch(() => {});

    changed = performance.now();
    let loaded = start;
    let asked = start;
    const complete = await waitFor(() => {
      if (adShowing(video)) return false;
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
    if (!complete) return null;
    // The browser counts a piece as loaded while it's still coming in, and `join` can only use whole ones.
    const completeBy = performance.now() + COMPLETE_MS;
    for (;;) {
      const tracks = await takeTracks(frame);
      if (isStopped()) return null;
      try {
        return await join({ tracks, start, end, size });
      } catch (error) {
        if (isStopped()) return null;
        if (performance.now() > completeBy) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  } finally {
    signal.removeEventListener("abort", cleanUp);
    cleanUp();
  }
}

/** A player of the size YouTube needs to start, behind the page and out of reach. */
function createFrame(videoId: string, start: number, codec: CopyCodec): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.id = COPY_FRAME_ID;
  frame.name = captureFrameName(codec);
  frame.src = `/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(start)}s`;
  frame.allow = "autoplay";
  frame.tabIndex = -1;
  frame.inert = true;
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText =
    "position:fixed;left:0;top:0;width:480px;height:270px;border:0;opacity:0;pointer-events:none;z-index:-1";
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

/** Asks entrypoints/capture.content.ts in the frame for what the player was given. */
function takeTracks(frame: HTMLIFrameElement, timeout = REPLY_MS): Promise<CapturedTrack[]> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
    const receive = (event: MessageEvent) => {
      const reply = event.data as CaptureReply | null;
      if (event.origin !== location.origin || reply?.type !== CAPTURE_REPLY) return;
      finish();
      if (reply.tracks) resolve(reply.tracks);
      else reject(new Error("the player's data wasn't captured"));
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

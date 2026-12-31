import {
  COPY_FRAME_ID,
  PLAYER_REPLY,
  PLAYER_REQUEST,
  type PlayerId,
  type PlayerReply,
  type PlayerRequest,
} from "../lib/playerMessages.ts";
import type { QualityInfo } from "../lib/quality.ts";

const POLL_MS = 100;
// The new quality has to stay ready this long, over at least two checks: YouTube reloads the video on a
// change. Not a number of checks, because in a covered window each one can take 2 seconds.
const STEADY_MS = 300;
const TIMEOUT_MS = 15_000;
const NUDGE_MS = 1500;
const STUCK_MS = 4000;

/** Asks entrypoints/player.content.ts, which answers before dispatchEvent returns; null if it can't. */
function ask(request: PlayerRequest): PlayerReply {
  let reply: PlayerReply = null;
  const receive = (event: Event) => {
    reply = JSON.parse((event as CustomEvent<string>).detail) as PlayerReply;
  };
  document.addEventListener(PLAYER_REPLY, receive);
  document.dispatchEvent(new CustomEvent(PLAYER_REQUEST, { detail: JSON.stringify(request) }));
  document.removeEventListener(PLAYER_REPLY, receive);
  return reply;
}

function playerOf(video: HTMLVideoElement): PlayerId {
  if (video.ownerDocument !== document) {
    const frame = video.ownerDocument.defaultView?.frameElement;
    return frame?.id === COPY_FRAME_ID ? "copy" : "preview";
  }
  return video.closest("#shorts-player") ? "shorts-player" : "movie_player";
}

/** What the player offers and plays, or null when YouTube's player can't be asked. */
export function readQuality(video: HTMLVideoElement): QualityInfo | null {
  return ask({ action: "read", player: playerOf(video) });
}

/**
 * Switches the player to `quality` (null: whatever plays now) and keeps it there, so "Auto" can't change
 * it while useClipRecorder records. `required`: the user picked it, so another one won't do. Resolves once that quality is ready to play; `false` if it never is,
 * or if `isStopped` says the save was stopped.
 */
export async function holdQuality(
  video: HTMLVideoElement,
  quality: string | null,
  required: boolean,
  isStopped: () => boolean,
): Promise<boolean> {
  const player = playerOf(video);
  const wanted = quality ?? readQuality(video)?.current;
  // Without the player's methods, saving still works at whatever is playing.
  if (!wanted) return !required;
  ask({ action: "hold", player, quality: wanted });
  const started = performance.now();
  let steadySince: number | null = null;
  let nudged = false;
  while (performance.now() - started < TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (isStopped()) {
      if (nudged) video.pause();
      return false;
    }
    const ready = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking;
    const steady = ready && readQuality(video)?.current === wanted;
    if (!steady) steadySince = null;
    else steadySince ??= performance.now();
    // In a hidden window YouTube loads nothing for a paused video, so it has to play for a moment.
    if (ready && nudged) video.pause();
    else if (!ready && !nudged && performance.now() - started > NUDGE_MS) {
      nudged = true;
      video.play().catch(() => {});
    }
    if (steadySince !== null && performance.now() - steadySince >= STEADY_MS) return true;
    // The right quality at a spot that won't load: seekPaused gets it going again.
    const stuck = performance.now() - started > STUCK_MS && !ready;
    if (stuck && readQuality(video)?.current === wanted) {
      video.pause();
      return true;
    }
  }
  if (nudged) video.pause();
  return !required;
}

/** Gives the player back the quality setting it had before holdQuality. */
export function releaseQuality() {
  ask({ action: "release" });
}

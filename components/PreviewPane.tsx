import { useEffect, useRef, useState, type RefObject } from "react";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";
import type { Range } from "../lib/trim.ts";
import { RUN_UP_S } from "../media/seek.ts";
import { adShowing } from "../media/ad.ts";
import { showOnlyPlayer } from "../media/playerFrame.ts";
import Icon from "./Icon.tsx";
import PreviewSeek from "./PreviewSeek.tsx";
import PreviewVolume from "./PreviewVolume.tsx";

interface PreviewPaneProps {
  videoId: string;
  /** The page's own video, for its sound level. */
  mainVideo: HTMLVideoElement;
  range: Range;
  /** A save is recording this player (useClipRecorder): silent, and only watched here. */
  saving: boolean;
  /** The player's video once it's loaded, for the save. */
  ownVideo: RefObject<HTMLVideoElement | null>;
  /** Where copyStream puts its player. It covers the preview while it shows an ad, so that can be skipped. */
  copySlot: RefObject<HTMLDivElement | null>;
  /** That ad is showing now: the preview is silent under it. */
  covered: boolean;
  /** The frame to show while trimming, or null to loop the clip. */
  scrubTo: number | null;
  /** Told the preview's time, for the trim bar. */
  onTime: (time: number) => void;
  /** The second player didn't load (offline, blocked or removed by YouTube). */
  onUnavailable: () => void;
}

// What the user picked with PreviewVolume, kept for the next time the panel opens on this page.
let chosenSound: { volume: number; muted: boolean } | null = null;

const LOAD_TIMEOUT_MS = 15_000;
const RETRY_PLAY_MS = 500;
const HIDDEN_CHECK_MS = 200;
const STUCK_MS = 1500;
const SEEK_TOLERANCE_S = 0.5;
// The clip's last frames: at its very end the preview would start over.
const END_MARGIN_S = 0.05;

/**
 * The clip in a player of its own, so ClipPanel's preview and saves never touch the page's video. It's the watch
 * page in a small frame: YouTube refuses its embedded player on youtube.com (error 152, 2026-12-30).
 * The frame is same-origin, so its video can be driven from here.
 */
export default function PreviewPane({
  videoId,
  mainVideo,
  range,
  saving,
  ownVideo,
  copySlot,
  covered,
  scrubTo,
  onTime,
  onUnavailable,
}: PreviewPaneProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [ad, setAd] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [shownTime, setShownTime] = useState(0);
  // Until the user picks something, the preview has the page's volume and one sound plays at a time:
  // it's silent while the page's video plays.
  const [chosen, setChosen] = useState(chosenSound);
  const [pageVolume, setPageVolume] = useState(mainVideo.volume);
  const [pageSilences, setPageSilences] = useState(mainVideo.muted || !mainVideo.paused);
  const sound = chosen ?? { volume: pageVolume, muted: pageSilences };
  // Where PreviewSeek wants the preview to go, until it's there; it stays paused while the thumb is held.
  const seek = useRef<{ time: number; held: boolean } | null>(null);
  // Only the address the frame starts with: changing it would reload the frame.
  const [source] = useState(() => `/watch?v=${videoId}&t=${range.start}s`);

  const latest = useRef({
    range,
    saving,
    covered,
    scrubTo,
    playing,
    chosen,
    onTime,
    onUnavailable,
  });
  useEffect(() => {
    latest.current = {
      range,
      saving,
      covered,
      scrubTo,
      playing,
      chosen,
      onTime,
      onUnavailable,
    };
  });

  useEffect(() => {
    let loadedBy = performance.now() + LOAD_TIMEOUT_MS;
    let video: HTMLVideoElement | null = null;
    let lastPlay = 0;
    let lastFocused: HTMLElement | null = null;
    let lastScrub: number | null = null;
    let lastSeek: number | null = null;
    let wasLooping = false;
    let lastStart: number | null = null;
    let seekingSince = performance.now();
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const now = performance.now();
      // Every frame, or by timer in a hidden window, which draws none.
      if (!document.hidden) request = requestAnimationFrame(step);
      else timer = setTimeout(step, HIDDEN_CHECK_MS);
      const page = frame.current?.contentDocument;
      showOnlyPlayer(frame.current);
      const player = page?.getElementById("movie_player");
      const inAd = player?.classList.contains("ad-showing") ?? false;
      setAd(inAd);
      // YouTube's page focuses its player, which would take the keyboard (Esc, Tab) from the panel.
      const root = frame.current?.getRootNode() as ShadowRoot | undefined;
      const focused = root?.activeElement;
      if (focused && focused !== frame.current) lastFocused = focused as HTMLElement;
      else if (focused && !inAd) lastFocused?.focus({ preventScroll: true });
      const pageSound = { volume: mainVideo.volume, muted: mainVideo.muted || !mainVideo.paused };
      setPageVolume(pageSound.volume);
      setPageSilences(pageSound.muted);
      const { range: clip, saving: inUse } = latest.current;
      const { scrubTo: scrub, playing: wanted } = latest.current;
      const current = player?.querySelector("video") ?? null;
      if (inUse && current && !current.muted) current.muted = true;
      // YouTube starts its player by itself, which it has to for loading, next to the page's video.
      if (!video && current && !current.muted) current.muted = true;
      if (inAd) loadedBy = now + LOAD_TIMEOUT_MS;
      // The panel is hidden while the page's video shows an ad, so nothing may be heard from here.
      const hiddenByAd = !inUse && adShowing(mainVideo);
      if (!hiddenByAd && !video && current?.paused && now - lastPlay > RETRY_PLAY_MS) {
        lastPlay = now;
        current.play().catch(() => {});
      }

      if (hiddenByAd) {
        wasLooping = false;
        seekingSince = now;
        loadedBy = now + LOAD_TIMEOUT_MS;
        if (current && !current.paused) current.pause();
      }

      // YouTube's page sometimes reloads itself. The old video still counts as connected then, in its
      // discarded page, so it has to be compared with the one in the frame now.
      if (video && video !== current) {
        video = null;
        ownVideo.current = null;
        loadedBy = now + LOAD_TIMEOUT_MS;
      }
      if (!video) {
        if (current && current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !inAd) {
          video = current;
          ownVideo.current = current;
          seekingSince = now;
          // Reaching the very end must not start YouTube's next video.
          video.loop = true;
          setReady(true);
        } else if (now > loadedBy) {
          cancelAnimationFrame(request);
          clearTimeout(timer);
          latest.current.onUnavailable();
        }
      }
      if (!video || hiddenByAd || inAd) return;
      const showTime = (time: number) => {
        latest.current.onTime(time);
        const inClip = Math.min(Math.max(time - clip.start, 0), clip.end - clip.start);
        setShownTime(Math.round(inClip * 10) / 10);
      };
      if (inUse) {
        seek.current = null;
        wasLooping = false;
        seekingSince = now;
        showTime(video.currentTime);
        return;
      }
      const { volume, muted: silent } = latest.current.chosen ?? pageSound;
      const muted = silent || latest.current.covered;
      if (video.muted !== muted) video.muted = muted;
      if (video.volume !== volume) video.volume = volume;

      // A spot YouTube won't load (see media/seek.ts): from a bit earlier it does, and the check for being
      // outside the clip then goes to the right time.
      if (!video.seeking) seekingSince = now;
      else if (now - seekingSince > STUCK_MS) {
        seekingSince = now;
        lastScrub = null;
        lastSeek = null;
        video.currentTime = Math.max(0, video.currentTime - RUN_UP_S);
      }

      if (scrub !== null) {
        seek.current = null;
        if (!video.paused) video.pause();
        // One seek at a time; the newest position is picked up when the last one lands.
        if (scrub !== lastScrub && !video.seeking) {
          lastScrub = scrub;
          video.currentTime = scrub;
        }
        latest.current.onTime(scrub);
        return;
      }
      const target = seek.current;
      if (target) {
        const { held } = target;
        const to = Math.max(clip.start, Math.min(target.time, clip.end - END_MARGIN_S));
        if (held && !video.paused) video.pause();
        if (to !== lastSeek && !video.seeking) {
          lastSeek = to;
          video.currentTime = to;
        } else if (!held && !video.seeking) seek.current = null;
        showTime(to);
        return;
      }
      lastSeek = null;
      const time = video.currentTime;
      // While paused it shows the clip's first frame, also after the start was changed.
      const moved = !wanted && clip.start !== lastStart;
      const outside = moved || time >= clip.end || time < clip.start - SEEK_TOLERANCE_S;
      if ((!wasLooping || lastScrub !== null || outside) && !video.seeking) {
        video.currentTime = clip.start;
        lastStart = clip.start;
      }
      wasLooping = true;
      lastScrub = null;
      if (!wanted && !video.paused) video.pause();
      if (wanted && video.paused && now - lastPlay > RETRY_PLAY_MS) {
        lastPlay = now;
        video.play().catch(() => {});
      }
      showTime(time);
    };
    step();
    const restart = () => {
      cancelAnimationFrame(request);
      clearTimeout(timer);
      step();
    };
    document.addEventListener("visibilitychange", restart);
    return () => {
      document.removeEventListener("visibilitychange", restart);
      ownVideo.current = null;
      cancelAnimationFrame(request);
      clearTimeout(timer);
    };
  }, [mainVideo, ownVideo]);

  return (
    <div className="preview">
      <div className="preview-screen" data-ad={ad || undefined}>
        <iframe
          ref={frame}
          className="preview-frame"
          src={source}
          title={STRINGS.panel.previewFrame}
          allow="autoplay"
          tabIndex={ad ? 0 : -1}
        />
        <div ref={copySlot} className="copy-slot" data-ad={covered || undefined} />
        {!ready && !ad && !covered && (
          <p className="preview-loading">{STRINGS.panel.previewLoading}</p>
        )}
      </div>
      <div className="preview-bar">
        <PreviewSeek
          position={shownTime}
          length={range.end - range.start}
          locked={saving || !ready}
          onSeek={(position, held) => {
            seek.current = { time: range.start + position, held };
            setShownTime(position);
          }}
        />
        <button
          type="button"
          className="icon-button"
          aria-disabled={saving}
          aria-label={playing ? STRINGS.panel.previewPause : STRINGS.panel.previewPlay}
          onClick={() => {
            if (!saving) setPlaying(!playing);
          }}
        >
          <Icon name={playing ? "pause" : "play"} size={24} />
        </button>
        <span>
          {formatTime(Math.floor(shownTime))} / {formatTime(range.end - range.start)}
        </span>
        <PreviewVolume
          volume={sound.volume}
          muted={saving || sound.muted}
          locked={saving}
          onChange={(next) => {
            chosenSound = next;
            setChosen(next);
          }}
        />
      </div>
    </div>
  );
}

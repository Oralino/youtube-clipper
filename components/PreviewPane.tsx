import { useEffect, useRef, useState, type RefObject } from "react";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";
import type { Range } from "../lib/trim.ts";
import { RUN_UP_S } from "../media/seek.ts";
import Icon from "./Icon.tsx";

interface PreviewPaneProps {
  videoId: string;
  /** The page's own video, for its sound level. */
  mainVideo: HTMLVideoElement;
  range: Range;
  /** Closed, it stays loaded and paused, so opening it again is instant and a save can use it. */
  open: boolean;
  /** A save is using this player (useClipRecorder): silent, and left alone here. */
  saving: boolean;
  /** The player's video once it's loaded, for the save. */
  ownVideo: RefObject<HTMLVideoElement | null>;
  /** The frame to show while trimming, or null to loop the clip. */
  scrubTo: number | null;
  /** Told the preview's time, for the trim bar. */
  onTime: (time: number) => void;
  /** The second player didn't load (offline, blocked or removed by YouTube). */
  onUnavailable: () => void;
  /** An ad shows or ends, so the panel can make room for it during a save. */
  onAd: (ad: boolean) => void;
}

const LOAD_TIMEOUT_MS = 15_000;
const RETRY_PLAY_MS = 500;
const CLOSED_CHECK_MS = 200;
const STUCK_MS = 1500;
const SEEK_TOLERANCE_S = 0.5;
const STYLE_ID = "clip-ext-preview-style";
// Leaves only the video of the watch page in the frame. During an ad YouTube's own controls stay, so
// "Skip" works.
const FRAME_CSS = `
html, body { overflow: hidden !important; background: #000 !important; }
body > :not(ytd-app) { display: none !important; }
#movie_player { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; background: #000 !important; }
#movie_player:not(.ad-showing) > :not(.html5-video-container) { display: none !important; }
#movie_player .html5-video-container, #movie_player video { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; object-fit: contain !important; }
`;

/**
 * The clip in a player of its own, so ClipPanel's preview and saves never touch the page's video. It's the watch
 * page in a small frame: YouTube refuses its embedded player on youtube.com (error 152, 2026-12-30).
 * The frame is same-origin, so its video can be driven from here.
 */
export default function PreviewPane({
  videoId,
  mainVideo,
  range,
  open,
  saving,
  ownVideo,
  scrubTo,
  onTime,
  onUnavailable,
  onAd,
}: PreviewPaneProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [ad, setAd] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [shownTime, setShownTime] = useState(0);
  // Only the address the frame starts with: changing it would reload the frame.
  const [source] = useState(() => `/watch?v=${videoId}&t=${range.start}s`);

  const latest = useRef({ range, open, saving, scrubTo, playing, onTime, onUnavailable });
  useEffect(() => {
    latest.current = { range, open, saving, scrubTo, playing, onTime, onUnavailable };
  });

  const reportAd = useRef(onAd);
  useEffect(() => {
    reportAd.current = onAd;
  });
  useEffect(() => reportAd.current(ad), [ad]);

  useEffect(() => {
    let loadedBy = performance.now() + LOAD_TIMEOUT_MS;
    let video: HTMLVideoElement | null = null;
    let lastPlay = 0;
    let lastScrub: number | null = null;
    let wasOpen = false;
    let seekingSince = performance.now();
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const now = performance.now();
      // Every frame while it's seen. Closed, only often enough to keep a late-loading video quiet, and
      // in a hidden window, which draws no frames, to keep the clip looping.
      if ((latest.current.open || latest.current.saving) && !document.hidden)
        request = requestAnimationFrame(step);
      else timer = setTimeout(step, CLOSED_CHECK_MS);
      const page = frame.current?.contentDocument;
      if (page?.head && page.URL !== "about:blank" && !page.getElementById(STYLE_ID)) {
        const style = page.createElement("style");
        style.id = STYLE_ID;
        style.textContent = FRAME_CSS;
        page.head.append(style);
      }
      const player = page?.getElementById("movie_player");
      const inAd = player?.classList.contains("ad-showing") ?? false;
      setAd(inAd);
      const { range: clip, open: isOpen, saving: inUse } = latest.current;
      const { scrubTo: scrub, playing: wanted } = latest.current;
      const current = player?.querySelector("video") ?? null;
      if (inUse && current && !current.muted) current.muted = true;
      if (inAd) loadedBy = now + LOAD_TIMEOUT_MS;
      // Closed before it had loaded, it was paused; a save needs it to go on.
      if (inUse && !video && current?.paused && now - lastPlay > RETRY_PLAY_MS) {
        lastPlay = now;
        current.play().catch(() => {});
      }

      if (!isOpen && !inUse) {
        wasOpen = false;
        seekingSince = now;
        loadedBy = now + LOAD_TIMEOUT_MS;
        if (current && !current.paused) current.pause();
      }

      if (video && !video.isConnected) {
        video = null;
        ownVideo.current = null;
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
      if (inUse) {
        wasOpen = false;
        seekingSince = now;
      }
      if (!video || !isOpen || inUse || inAd) return;
      if (!wasOpen) {
        video.muted = mainVideo.muted;
        video.volume = mainVideo.volume;
      }

      // A spot YouTube won't load (see media/seek.ts): from a bit earlier it does, and the check for being
      // outside the clip then goes to the right time.
      if (!video.seeking) seekingSince = now;
      else if (now - seekingSince > STUCK_MS) {
        seekingSince = now;
        lastScrub = null;
        video.currentTime = Math.max(0, video.currentTime - RUN_UP_S);
      }

      if (scrub !== null) {
        if (!video.paused) video.pause();
        // One seek at a time; the newest position is picked up when the last one lands.
        if (scrub !== lastScrub && !video.seeking) {
          lastScrub = scrub;
          video.currentTime = scrub;
        }
        latest.current.onTime(scrub);
        return;
      }
      const time = video.currentTime;
      const outside = time >= clip.end || time < clip.start - SEEK_TOLERANCE_S;
      if ((!wasOpen || lastScrub !== null || outside) && !video.seeking) {
        video.currentTime = clip.start;
      }
      wasOpen = true;
      lastScrub = null;
      if (!wanted && !video.paused) video.pause();
      if (wanted && video.paused && now - lastPlay > RETRY_PLAY_MS) {
        lastPlay = now;
        video.play().catch(() => {});
      }
      latest.current.onTime(time);
      setShownTime(Math.floor(Math.min(Math.max(time - clip.start, 0), clip.end - clip.start)));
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

  const shown = open || (saving && ad);
  return (
    // During a save an ad has to be seen, to be skipped.
    <div className="preview" data-parked={!shown || undefined} inert={!shown}>
      <div className="preview-screen" data-ad={ad || undefined}>
        <iframe
          ref={frame}
          className="preview-frame"
          src={source}
          title={STRINGS.panel.previewFrame}
          allow="autoplay"
          tabIndex={ad ? 0 : -1}
        />
        {!ready && !ad && <p className="preview-loading">{STRINGS.panel.previewLoading}</p>}
      </div>
      <div className="preview-bar">
        <button
          type="button"
          className="icon-button"
          aria-label={playing ? STRINGS.panel.previewPause : STRINGS.panel.previewPlay}
          onClick={() => setPlaying(!playing)}
        >
          <Icon name={playing ? "pause" : "play"} size={24} />
        </button>
        <span>
          {formatTime(shownTime)} / {formatTime(range.end - range.start)}
        </span>
      </div>
    </div>
  );
}

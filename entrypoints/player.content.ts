import {
  COPY_FRAME_ID,
  PLAYER_REPLY,
  PLAYER_REQUEST,
  type PlayerId,
  type PlayerReply,
  type PlayerRequest,
} from "../lib/playerMessages.ts";
import { copyCodec, copySize, type StreamFormat } from "../lib/quality.ts";

/** Changes the quality without starting a paused video: YouTube resumes what it thinks was playing. */
function setQuality(player: Player, quality: string) {
  const paused = player.querySelector("video")?.paused;
  player.setPlaybackQualityRange?.(quality, quality);
  if (paused) player.pauseVideo?.();
}

// Where YouTube remembers the quality for the next video, in every tab.
const STORED_QUALITY = "yt-player-quality";

function findPlayer(id: PlayerId): Player | null {
  if (id !== "preview" && id !== "copy") return document.getElementById(id);
  const panel = document.querySelector("clip-ext-panel")?.shadowRoot;
  const frame =
    id === "copy" ? document.getElementById(COPY_FRAME_ID) : panel?.querySelector("iframe");
  const page = (frame as HTMLIFrameElement | null | undefined)?.contentDocument;
  return page?.getElementById("movie_player") ?? null;
}

// YouTube's player element. These methods are undocumented, so any of them may be missing.
type Player = HTMLElement & {
  getAvailableQualityData?: () => { quality: string; qualityLabel: string; isPlayable?: boolean }[];
  getPlaybackQuality?: () => string;
  getPreferredQuality?: () => string;
  getPlayerResponse?: () => {
    streamingData?: { adaptiveFormats?: StreamFormat[] };
  };
  setPlaybackQualityRange?: (min: string, max: string) => void;
  pauseVideo?: () => void;
};

/**
 * Reads and sets the player's quality for media/playerQuality.ts. It runs in the page's world, because
 * content scripts can't see methods YouTube adds to its elements. Replies synchronously.
 */
export default defineContentScript({
  matches: ["*://www.youtube.com/*"],
  world: "MAIN",
  main() {
    let held: { player: Player; before: string; stored: string | null } | null = null;

    const release = () => {
      if (!held) return;
      const { player, before, stored } = held;
      held = null;
      try {
        // Closing the panel may already have taken the preview's player away.
        if (player.isConnected) setQuality(player, before);
      } finally {
        // Last, because setting the quality also stores it.
        if (stored === null) localStorage.removeItem(STORED_QUALITY);
        else localStorage.setItem(STORED_QUALITY, stored);
      }
    };

    const read = (player: Player | null): PlayerReply => {
      const data = player?.getAvailableQualityData?.() ?? [];
      const current = player?.getPlaybackQuality?.();
      if (!current || !player?.setPlaybackQualityRange || data.length === 0) return null;
      let formats: StreamFormat[] = [];
      try {
        const adaptive = player.getPlayerResponse?.()?.streamingData?.adaptiveFormats;
        if (Array.isArray(adaptive)) formats = adaptive;
      } catch {
        // Undocumented method: missing or throwing only leaves codecs unknown.
      }
      const options = data
        .filter((entry) => entry.isPlayable !== false && entry.qualityLabel)
        .map((entry) => {
          const codec = copyCodec(formats, entry.quality);
          const size = copySize(formats, entry.quality, codec);
          return { quality: entry.quality, label: entry.qualityLabel, codec, size };
        });
      return { options, current };
    };

    const handle = (request: PlayerRequest): PlayerReply => {
      if (request.action === "release") {
        release();
        return null;
      }
      const player = findPlayer(request.player);
      if (request.action === "hold" && player?.setPlaybackQualityRange) {
        if (held?.player !== player) {
          release();
          held = {
            player,
            before: player.getPreferredQuality?.() ?? "auto",
            stored: localStorage.getItem(STORED_QUALITY),
          };
        }
        setQuality(player, request.quality);
      }
      return read(player);
    };

    document.addEventListener(PLAYER_REQUEST, (event) => {
      let reply: PlayerReply = null;
      try {
        reply = handle(JSON.parse((event as CustomEvent<string>).detail) as PlayerRequest);
      } catch {
        // YouTube changed something: the panel then works without the quality picker.
      }
      document.dispatchEvent(new CustomEvent(PLAYER_REPLY, { detail: JSON.stringify(reply) }));
    });
    // YouTube remembers the quality, so closing the tab during a save must not leave ours behind.
    window.addEventListener("pagehide", release);
  },
});

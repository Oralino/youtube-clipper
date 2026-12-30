import {
  PLAYER_REPLY,
  PLAYER_REQUEST,
  type PlayerReply,
  type PlayerRequest,
} from "../lib/playerMessages.ts";

/** Changes the quality without starting a paused video: YouTube resumes what it thinks was playing. */
function setQuality(player: Player, quality: string) {
  const paused = player.querySelector("video")?.paused;
  player.setPlaybackQualityRange?.(quality, quality);
  if (paused) player.pauseVideo?.();
}

// YouTube's player element. These methods are undocumented, so any of them may be missing.
type Player = HTMLElement & {
  getAvailableQualityData?: () => { quality: string; qualityLabel: string; isPlayable?: boolean }[];
  getPlaybackQuality?: () => string;
  getPreferredQuality?: () => string;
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
    let held: { player: Player; before: string } | null = null;

    const release = () => {
      if (!held) return;
      const { player, before } = held;
      held = null;
      setQuality(player, before);
    };

    const read = (player: Player | null): PlayerReply => {
      const data = player?.getAvailableQualityData?.() ?? [];
      const current = player?.getPlaybackQuality?.();
      if (!current || !player?.setPlaybackQualityRange || data.length === 0) return null;
      const options = data
        .filter((entry) => entry.isPlayable !== false && entry.qualityLabel)
        .map((entry) => ({ quality: entry.quality, label: entry.qualityLabel }));
      return { options, current };
    };

    const handle = (request: PlayerRequest): PlayerReply => {
      if (request.action === "release") {
        release();
        return null;
      }
      const player = document.getElementById(request.player) as Player | null;
      if (request.action === "hold" && player?.setPlaybackQualityRange) {
        if (held?.player !== player) {
          release();
          held = { player, before: player.getPreferredQuality?.() ?? "auto" };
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

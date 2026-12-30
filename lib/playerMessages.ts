import type { QualityInfo } from "./quality.ts";

// Messages between the content script and entrypoints/player.content.ts, which runs in YouTube's own
// page world, the only place the player's methods exist. Both are DOM events on `document` with JSON
// strings, because objects can't cross between the two worlds in Firefox. The page could read or fake
// them, which is harmless: they carry nothing but the player's quality.
export const PLAYER_REQUEST = "clip-ext-player-request";
export const PLAYER_REPLY = "clip-ext-player-reply";

export type PlayerId = "movie_player" | "shorts-player";

export type PlayerRequest =
  | { action: "read"; player: PlayerId }
  /** Keeps the player at `quality` until "release", remembering what the user had picked. */
  | { action: "hold"; player: PlayerId; quality: string }
  | { action: "release" };

export type PlayerReply = QualityInfo | null;

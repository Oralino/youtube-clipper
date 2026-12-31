import type { Mp4Video } from "./convertToMp4.ts";

// Messages between the content script and the background page, which does the MP4 conversion
// (it failed in the content script in Firefox; see entrypoints/background.ts).
export const CONVERT_PORT = "convert-to-mp4";

/**
 * Sent now and then during a conversion. Firefox closes a background page after 30 seconds without
 * extension events, however busy it is, and a message arriving counts as one.
 */
export const KEEP_ALIVE = "keep-alive";

export interface ConvertRequest {
  webm: ArrayBuffer;
  video: Mp4Video;
}

export type ConvertResponse =
  | { type: "progress"; progress: number }
  | { type: "done"; mp4: ArrayBuffer }
  | { type: "error"; message: string };

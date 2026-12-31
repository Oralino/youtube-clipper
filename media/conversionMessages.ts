import type { CopyJob } from "../lib/streamCapture.ts";
import type { Mp4Conversion, Mp4Video } from "./convertToMp4.ts";

// Messages between the content script and the background page, which does the MP4 conversion and
// lossless stream copy (conversion failed in the content script in Firefox; see
// entrypoints/background.ts).
export const CONVERT_PORT = "convert-to-mp4";

/**
 * Sent now and then during a conversion or copy. Firefox closes a background page after 30 seconds
 * without extension events, however busy it is, and a message arriving counts as one.
 */
export const KEEP_ALIVE = "keep-alive";

export interface ConvertRequest {
  type: "convert";
  webm: ArrayBuffer;
  video: Mp4Video;
}

export interface CopyRequest {
  type: "copy";
  job: CopyJob;
}

/** A copy in progress. */
export interface CopyConversion extends Mp4Conversion {
  /** Resolves once the captured data turns out to have the whole clip; if it doesn't, `result` rejects. */
  complete: Promise<void>;
}

export type BackgroundRequest = ConvertRequest | CopyRequest;

export type ConvertResponse =
  | { type: "progress"; progress: number }
  /** A copy has all the data it needs. */
  | { type: "complete" }
  | { type: "done"; mp4: ArrayBuffer }
  | { type: "error"; message: string };

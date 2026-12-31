/** The video formats a clip can be copied in. */
export type CopyCodec = "avc1" | "av01" | "vp9";

/** What one of the player's buffers was given, from entrypoints/capture.content.ts. */
export interface CapturedTrack {
  /** Its MIME type, like `video/mp4; codecs="avc1.64002A"`. */
  type: string;
  /**
   * The bytes in the order they were added: MP4 fragments, or WebM for VP9. A new run starts where the
   * player aborted, so the last piece of a run can be cut short.
   */
  runs: Blob[];
}

/** A clip to put together from what was captured, for media/copyToMp4.ts. Times are the video's own. */
export interface CopyJob {
  tracks: CapturedTrack[];
  start: number;
  end: number;
  /**
   * How long before `end` the picture or sound may stop, in seconds. More than a frame only for a clip up to
   * the end of the video, where one of them is often a bit shorter.
   */
  endGap: number;
  /** The size of the chosen quality: with several captured, only this one is used. */
  size: { width: number; height: number };
  /** The size to enlarge the picture to, when "Upscale" is on. */
  upscale?: { width: number; height: number };
}

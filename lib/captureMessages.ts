import type { CapturedTrack, CopyCodec } from "./streamCapture.ts";

// How media/copyStream.ts and entrypoints/capture.content.ts work together. The capture script runs in the
// page's own world of a frame made for one save; the frame's name turns it on and says which format to allow.
// The request is a DOM event on the frame's document, and the reply a window message to the page around it,
// because that is the way Blobs get across in both browsers.
const FRAME_PREFIX = "clip-ext-copy:";
export const CAPTURE_REQUEST = "clip-ext-capture-request";
export const CAPTURE_REPLY = "clip-ext-capture-reply";

export interface CaptureReply {
  type: typeof CAPTURE_REPLY;
  /** What the video now playing was given, or null when that can't be told. */
  tracks: CapturedTrack[] | null;
}

export function captureFrameName(codec: CopyCodec): string {
  return FRAME_PREFIX + codec;
}

/** The format a frame may play, or null for every frame that isn't ours. */
export function captureCodec(frameName: string): CopyCodec | null {
  const codec = frameName.startsWith(FRAME_PREFIX) ? frameName.slice(FRAME_PREFIX.length) : "";
  return codec === "avc1" || codec === "av01" || codec === "vp9" ? codec : null;
}

/**
 * Whether YouTube may use a media type in a frame that allows `codec`: only that video format, and only AAC
 * sound, which every MP4 player knows. H.264 stays allowed beside AV1, because YouTube's player doesn't
 * start on AV1 alone (Firefox, 2026-12-30); AV1 is only chosen for qualities that have no H.264. Types naming no codec pass, since YouTube probes with those too.
 */
export function captureAllows(codec: CopyCodec, type: string): boolean {
  const kind = /^\s*(video|audio)\//i.exec(type)?.[1]?.toLowerCase();
  const named = /codecs\s*=\s*"?([^";]+)/i.exec(type)?.[1]?.toLowerCase();
  if (!kind) return true;
  if (!named) return kind === "video" || !/webm/i.test(type);
  return named.split(",").every((entry) => {
    const name = entry.trim();
    if (/^(mp4a\.40|mp4a$)/.test(name)) return true;
    if (codec === "vp9") return /^(vp9(\.0)?$|vp09\.00)/.test(name);
    // The fourth field of AV1 is its bit depth; more than 8 is HDR.
    if (codec === "av01" && /^av01(\.\d+\.\w+(\.08|$)|$)/.test(name)) return true;
    if (codec === "av01") return name.startsWith("avc1");
    return name.startsWith(codec);
  });
}

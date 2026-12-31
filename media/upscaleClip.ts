import { EncodedPacket } from "mediabunny";
import { avcCodecFor, avcCodecOf, joinNals, withColour, writeAvcC } from "../lib/h264.ts";
import { upscaledBitrate } from "../lib/recording.ts";
import type { EncodedVideo } from "./cleanStart.ts";
import { encodeFrames, type EncodedRun, frameRateOf, toAvcRun } from "./encodeFrames.ts";
import { createUpscaler } from "./upscaler.ts";

const EPS = 1e-4;
// A new encoder in Firefox (see steadyEncoder.ts), a keyframe in Chrome, so players can skip through the clip.
const KEYFRAME_S = 2;
const HD_COLOURS: VideoColorSpaceInit = {
  primaries: "bt709",
  transfer: "bt709",
  matrix: "bt709",
  fullRange: false,
};

/**
 * Makes the picture of a copied clip larger and sharper: every frame from `start` to `end` is decoded,
 * upscaled and encoded as H.264. Used by copyToMp4 when "Upscale" is on. `packets` begin at the keyframe
 * before `start`, in decoding order, and what's outside the clip is left out. Rejects without WebGL 2 or an
 * encoder for the size, and the clip is then recorded instead.
 */
export async function upscaleClip(
  packets: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  clip: { start: number; end: number; size: { width: number; height: number } },
  checkCancelled: () => void,
  onProgress: (progress: number) => void,
): Promise<EncodedVideo> {
  const { width, height } = clip.size;
  const shown = packets
    .filter(({ timestamp }) => timestamp >= clip.start - EPS && timestamp < clip.end - EPS)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (shown.length === 0) throw new Error("no frames to upscale");
  const fps = frameRateOf(shown);
  const source = { width: config.codedWidth ?? 0, height: config.codedHeight ?? 0 };
  const bitrate = upscaledBitrate(source, clip.size, fps);
  const every = Math.max(1, Math.round(fps * KEYFRAME_S));

  const encodeWith = async (hardwareAcceleration: HardwareAcceleration) => {
    const upscaler = createUpscaler(width, height);
    if (!upscaler) throw new Error("no WebGL 2 for upscaling");
    try {
      return await encodeFrames(packets, shown, config, {
        encoder: {
          codec: avcCodecFor(width, height, fps, bitrate),
          width,
          height,
          bitrate,
          framerate: Math.round(fps),
          latencyMode: "quality",
          hardwareAcceleration,
          avc: { format: "avc" },
        },
        picture: (frame) => upscaler.draw(frame),
        restartAfter: import.meta.env.FIREFOX ? every : Infinity,
        keyEvery: every,
        maxMs: Infinity,
        checkCancelled,
        onProgress,
      });
    } finally {
      upscaler.dispose();
    }
  };
  let runs: EncodedRun[];
  try {
    runs = await encodeWith("no-preference");
  } catch (error) {
    checkCancelled();
    if (import.meta.env.FIREFOX) throw error;
    // Some PCs' H.264 hardware fails in Chrome; see "Format of recordings" in ARCHITECTURE.md.
    console.warn(
      "[Clipper for YouTube] Upscaling failed; trying without hardware encoding:",
      error,
    );
    runs = await encodeWith("prefer-software");
  }

  // Firefox's frames keep the video's own numbers for the colours, so its description too. Chrome's were
  // turned into HD ones.
  const colorSpace = import.meta.env.FIREFOX ? config.colorSpace : HD_COLOURS;
  const parts = runs.map(toAvcRun).map(({ sets, samples }) => ({
    sets: { sps: withColour(sets.sps, colorSpace), pps: sets.pps },
    samples,
  }));
  const first = parts[0]!.sets;
  return {
    packets: parts.flatMap(({ sets, samples }) =>
      samples.map(({ nals, key, frame }) => {
        const { timestamp, duration } = shown[frame]!;
        // In every keyframe, because each encoder has a header of its own.
        const data = joinNals([...(key ? [sets.sps, sets.pps] : []), ...nals]);
        return new EncodedPacket(data, key ? "key" : "delta", timestamp, duration);
      }),
    ),
    config: {
      codec: avcCodecOf(first.sps),
      codedWidth: width,
      codedHeight: height,
      description: writeAvcC(first),
      colorSpace,
    },
  };
}

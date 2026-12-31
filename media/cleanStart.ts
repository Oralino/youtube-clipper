import { EncodedPacket } from "mediabunny";
import {
  avcCodecOf,
  joinNals,
  NAL_IDR,
  NAL_PPS,
  NAL_SPS,
  nalType,
  readAvcC,
  splitNals,
  withColourOf,
  writeAvcC,
} from "../lib/h264.ts";
import { withVp9ColourOf } from "../lib/vp9.ts";
import {
  bytesOf,
  encodeFrames,
  type EncodeOptions,
  type EncodedRun,
  frameRateOf,
  toAvcRun,
} from "./encodeFrames.ts";
import { createColourFixer } from "./trueColours.ts";

/** Video packets in decoding order, and the header they need. */
export interface EncodedVideo {
  packets: EncodedPacket[];
  config: VideoDecoderConfig;
}

const EPS = 1e-4;
// Keyframes are about 5 seconds apart on YouTube. With much more than that to encode it wouldn't be a copy.
const MAX_ENCODED_S = 12;
// Firefox encodes 4K at about 17 frames per second on a fast PC, so 5 seconds of 60 fps take 18.
const MAX_MS = 45_000;
// High, so the part made here looks like the rest: about 12 Mbps at 1080p30.
const BITS_PER_PIXEL = 0.2;
const MIN_BPS = 5_000_000;
const MAX_BPS = 40_000_000;
// Firefox's encoder only keeps its bitrate on average, so it's restarted (see steadyEncoder.ts).
const RESTART_S = 2;
const MAX_PARTS = 4;
const MIN_PART_FRAMES = 30;

/**
 * Lets a copied clip start with a keyframe exactly at `start`: encodes the frames from there to the
 * video's own next keyframe, and keeps everything after it as it is. Without this the file needs the frames
 * from the keyframe before, hidden, and players like VLC show them in a flash (owner's report, 2026-12-31).
 * Used by copyToMp4, for H.264 and VP9. `packets` begin at the keyframe before `start`, in decoding order.
 * Returns null when there's nothing to do; rejects when it can't be done, or not quickly enough.
 */
export async function cleanStart(
  codec: "avc" | "vp9",
  packets: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  start: number,
  checkCancelled: () => void,
  onProgress: (progress: number) => void,
): Promise<EncodedVideo | null> {
  if (!packets.some((packet) => packet.timestamp < start - EPS)) return null;
  const { codedWidth: width, codedHeight: height } = config;
  if (!width || !height || width % 2 || height % 2) throw new Error("unusual video size");

  const next = packets.findIndex(
    (packet, index) => index > 0 && packet.timestamp >= start - EPS && isRestart(codec, packet),
  );
  const before = next === -1 ? packets : packets.slice(0, next);
  const rest = next === -1 ? [] : packets.slice(next);
  const shown = before
    .filter((packet) => packet.timestamp >= start - EPS)
    .sort((a, b) => a.timestamp - b.timestamp);
  const last = shown.at(-1);
  if (!last) throw new Error("no frames to encode");
  if (rest.some((packet) => packet.timestamp <= last.timestamp)) throw new Error("frames overlap");
  const seconds = last.timestamp + last.duration - start;
  if (seconds > MAX_ENCODED_S) throw new Error("the next keyframe is too far away");

  const fps = frameRateOf(shown);
  const bitrate = Math.min(Math.max(width * height * fps * BITS_PER_PIXEL, MIN_BPS), MAX_BPS);
  const colours = createColourFixer(width, height);
  let runs: EncodedRun[];
  try {
    runs = await encodeInParts(partsFor(codec, shown), before, config, {
      encoder: {
        ...encoderFor(codec, config),
        width,
        height,
        bitrate: Math.round(bitrate),
        framerate: Math.round(fps),
      },
      picture: (frame) => colours.fix(frame),
      restartAfter: import.meta.env.FIREFOX ? Math.round(fps * RESTART_S) : Infinity,
      keyEvery: Infinity,
      maxMs: MAX_MS,
      checkCancelled,
      onProgress,
    });
  } finally {
    colours.dispose();
  }
  return codec === "avc"
    ? joinAvc(runs, shown, rest, config)
    : joinVp9(runs, shown, rest, config, before[0]!);
}

/** Only Firefox's VP9 encoder is slow enough (6 frames per second for a detailed 4K video) to need more than one. */
function partsFor(codec: "avc" | "vp9", shown: EncodedPacket[]): EncodedPacket[][] {
  const most = import.meta.env.FIREFOX && codec === "vp9" ? MAX_PARTS : 1;
  const count = Math.max(1, Math.min(most, Math.floor(shown.length / MIN_PART_FRAMES)));
  const size = Math.ceil(shown.length / count);
  return Array.from({ length: count }, (_, part) => shown.slice(part * size, (part + 1) * size));
}

/**
 * Encodes consecutive parts of the clip's start at the same time, because one encoder uses little of the
 * processor. Each part decodes from the keyframe before the clip again, which is much quicker than encoding.
 */
async function encodeInParts(
  parts: readonly EncodedPacket[][],
  packets: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  options: EncodeOptions,
): Promise<EncodedRun[]> {
  const progress = parts.map(() => 0);
  let failed = false;
  const encoded = await Promise.all(
    parts.map(async (part, index) => {
      const own = new Set(part);
      const last = packets.findLastIndex((packet) => own.has(packet));
      const first = parts.slice(0, index).reduce((sum, { length }) => sum + length, 0);
      try {
        const runs = await encodeFrames(packets.slice(0, last + 1), part, config, {
          ...options,
          checkCancelled: () => {
            options.checkCancelled();
            if (failed) throw new Error("another part failed");
          },
          onProgress: (value) => {
            progress[index] = value;
            options.onProgress?.(progress.reduce((sum, each) => sum + each, 0) / parts.length);
          },
        });
        return runs.map((run) => ({
          ...run,
          samples: run.samples.map((sample) => ({ ...sample, frame: first + sample.frame })),
        }));
      } catch (error) {
        failed = true;
        throw error;
      }
    }),
  );
  return encoded.flat();
}

/** Whether the rest can be decoded from this packet on, without what was before it. */
function isRestart(codec: "avc" | "vp9", packet: EncodedPacket): boolean {
  // H.264 also has keyframes that don't cut off what came before; only an IDR does.
  return codec === "avc"
    ? splitNals(packet.data).some((nal) => nalType(nal) === NAL_IDR)
    : packet.type === "key";
}

function encoderFor(
  codec: "avc" | "vp9",
  config: VideoDecoderConfig,
): Pick<VideoEncoderConfig, "codec" | "latencyMode" | "hardwareAcceleration" | "avc"> {
  if (codec === "vp9") {
    // Firefox's "quality" is many times slower at 4K, and no better at this bitrate (2026-12-31).
    const latencyMode = import.meta.env.FIREFOX ? "realtime" : "quality";
    return { codec: "vp09.00.51.08", latencyMode };
  }
  // At least level 4, because this bitrate is more than small sizes are allowed at their own level.
  const level = Math.max(parseInt(config.codec.slice(-2), 16) || 40, 40);
  return {
    codec: `avc1.6400${level.toString(16)}`,
    latencyMode: "quality",
    // Some PCs' H.264 hardware fails in Chrome; see "Format of recordings" in ARCHITECTURE.md.
    hardwareAcceleration: import.meta.env.FIREFOX ? "no-preference" : "prefer-software",
    avc: { format: "avc" },
  };
}

function joinAvc(
  runs: readonly EncodedRun[],
  shown: readonly EncodedPacket[],
  rest: readonly EncodedPacket[],
  config: VideoDecoderConfig,
): EncodedVideo {
  const source = config.description && readAvcC(bytesOf(config.description));
  if (!source) throw new Error("unusual H.264 header");
  const parts = runs.map(toAvcRun).map(({ sets, samples }) => ({
    sets: { sps: withColourOf(sets.sps, source.sps), pps: sets.pps },
    samples,
  }));
  const encoded = parts.flatMap(({ sets, samples }) =>
    samples.map(({ nals, key, frame }) => {
      const { timestamp, duration } = shown[frame]!;
      const data = joinNals([...(key ? [sets.sps, sets.pps] : []), ...nals]);
      return new EncodedPacket(data, key ? "key" : "delta", timestamp, duration);
    }),
  );
  // Both parts use the same numbers for their headers, so every keyframe brings its own along.
  const copied = rest.map((packet) => {
    const nals = splitNals(packet.data);
    if (!nals.some((nal) => nalType(nal) === NAL_IDR)) return packet;
    const slices = nals.filter((nal) => nalType(nal) !== NAL_SPS && nalType(nal) !== NAL_PPS);
    return packet.clone({ data: joinNals([source.sps, source.pps, ...slices]) });
  });
  const first = parts[0]!.sets;
  return {
    packets: [...encoded, ...copied],
    config: { ...config, codec: avcCodecOf(first.sps), description: writeAvcC(first) },
  };
}

/** VP9 has no header apart from its frames, so the parts only have to agree on the colours. */
function joinVp9(
  runs: readonly EncodedRun[],
  shown: readonly EncodedPacket[],
  rest: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  sourceKey: EncodedPacket,
): EncodedVideo {
  const encoded = runs.flatMap(({ samples }) =>
    samples.map(({ data, key, frame }) => {
      const { timestamp, duration } = shown[frame]!;
      const own = key ? withVp9ColourOf(data, sourceKey.data) : data;
      return new EncodedPacket(own, key ? "key" : "delta", timestamp, duration);
    }),
  );
  return { packets: [...encoded, ...rest], config };
}

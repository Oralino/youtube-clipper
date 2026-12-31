import { EncodedPacket } from "mediabunny";
import {
  joinNals,
  NAL_IDR,
  NAL_PPS,
  NAL_SLICE,
  NAL_SPS,
  nalType,
  type ParameterSets,
  readAvcC,
  splitNals,
  withColourOf,
  writeAvcC,
} from "../lib/h264.ts";

export interface CleanStart {
  /** The clip's packets, starting with a keyframe exactly at its start. */
  packets: EncodedPacket[];
  config: VideoDecoderConfig;
}

const EPS = 1e-4;
// Keyframes are about 5 seconds apart on YouTube. With much more than that to encode it wouldn't be a copy.
const MAX_ENCODED_S = 12;
const TIMEOUT_MS = 60_000;
// High for H.264, so the part made here looks like the rest: about 12 Mbps at 1080p30.
const BITS_PER_PIXEL = 0.2;
const MIN_BPS = 5_000_000;
const MAX_BPS = 40_000_000;
// Decoders have few pictures to give out, and stop (or crash, in Chrome) when they aren't returned.
const MAX_WAITING = 4;
// Firefox's encoder only keeps its bitrate on average, so it's restarted (see steadyEncoder.ts).
const RESTART_S = 2;

/**
 * Lets a copied H.264 clip start with a keyframe exactly at `start`: encodes the frames from there to the
 * video's own next keyframe, and keeps everything after it as it is. Without this the file needs the frames
 * from the keyframe before, hidden, and players like VLC show them in a flash (owner's report, 2026-12-31).
 * Used by copyToMp4. `packets` begin at the keyframe before `start`, in decoding order. Returns null when
 * there's nothing to do; rejects when it can't be done.
 */
export async function cleanStart(
  packets: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  start: number,
  checkCancelled: () => void,
): Promise<CleanStart | null> {
  if (!packets.some((packet) => packet.timestamp < start - EPS)) return null;
  const source = config.description && readAvcC(bytesOf(config.description));
  if (!source) throw new Error("unusual H.264 header");
  const { codedWidth: width, codedHeight: height } = config;
  if (!width || !height || width % 2 || height % 2) throw new Error("unusual video size");

  // Only from a real restart (IDR) can the rest be decoded without what was before it.
  const next = packets.findIndex(
    (packet, index) =>
      index > 0 &&
      packet.timestamp >= start - EPS &&
      splitNals(packet.data).some((nal) => nalType(nal) === NAL_IDR),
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

  const pieces = await encodeShown(
    before,
    shown,
    config,
    { width, height, seconds },
    checkCancelled,
  );
  const sets = pieces.map((piece) => ({
    sps: withColourOf(piece.sets.sps, source.sps),
    pps: piece.sets.pps,
  }));

  const encoded = pieces.flatMap((piece, index) =>
    piece.samples.map(({ nals, frame }, at) => {
      const { timestamp, duration } = shown[frame]!;
      const own = at === 0 ? [sets[index]!.sps, sets[index]!.pps] : [];
      const data = joinNals([...own, ...nals]);
      return new EncodedPacket(data, at === 0 ? "key" : "delta", timestamp, duration);
    }),
  );
  // Both parts use the same numbers for their headers, so every keyframe brings its own along.
  const copied = rest.map((packet) => {
    const nals = splitNals(packet.data);
    if (!nals.some((nal) => nalType(nal) === NAL_IDR)) return packet;
    const slices = nals.filter((nal) => nalType(nal) !== NAL_SPS && nalType(nal) !== NAL_PPS);
    return packet.clone({ data: joinNals([source.sps, source.pps, ...slices]) });
  });
  const first = sets[0]!;
  const codec = `avc1.${[...first.sps.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return {
    packets: [...encoded, ...copied],
    config: { ...config, codec, description: writeAvcC(first) },
  };
}

interface Piece {
  sets: ParameterSets;
  /** In decoding order; `frame` is the place in `shown`. */
  samples: { nals: Uint8Array[]; frame: number }[];
}

/** Decodes `before` and encodes its `shown` frames, as one or more pieces that each start with a keyframe. */
async function encodeShown(
  before: readonly EncodedPacket[],
  shown: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  { width, height, seconds }: { width: number; height: number; seconds: number },
  checkCancelled: () => void,
): Promise<Piece[]> {
  const fps = shown.length / seconds;
  const bitrate = Math.min(Math.max(width * height * fps * BITS_PER_PIXEL, MIN_BPS), MAX_BPS);
  // At least level 4, because this bitrate is more than small sizes are allowed at their own level.
  const level = Math.max(parseInt(config.codec.slice(-2), 16) || 40, 40);
  const encoderConfig: VideoEncoderConfig = {
    codec: `avc1.6400${level.toString(16)}`,
    width,
    height,
    bitrate: Math.round(bitrate),
    framerate: Math.round(fps),
    latencyMode: "quality",
    // Some PCs' H.264 hardware fails in Chrome; see "Format of recordings" in ARCHITECTURE.md.
    hardwareAcceleration: import.meta.env.FIREFOX ? "no-preference" : "prefer-software",
    avc: { format: "avc" },
  };
  if (!(await VideoEncoder.isConfigSupported(encoderConfig)).supported) {
    throw new Error("no H.264 encoder for this size");
  }

  const restartAfter = import.meta.env.FIREFOX ? Math.round(fps * RESTART_S) : Infinity;
  const firstShown = toMicroseconds(shown[0]!.timestamp);
  const waiting: VideoFrame[] = [];
  const chunks: { chunk: EncodedVideoChunk; part: number }[] = [];
  const headers: (Uint8Array | null)[] = [];
  const firstFrames: number[] = [];
  let failure: Error | null = null;
  const fail = (error: Error) => (failure ??= error);
  let encoder: VideoEncoder | null = null;
  let count = 0;

  const decoder = new VideoDecoder({
    output: (frame) => {
      // Half a millisecond, because hidden and shown frames are much further apart.
      if (frame.timestamp >= firstShown - 500) waiting.push(frame);
      else frame.close();
    },
    error: fail,
  });
  const startEncoder = () => {
    const part = headers.length;
    headers.push(null);
    firstFrames.push(count);
    const created = new VideoEncoder({
      output: (chunk, metadata) => {
        chunks.push({ chunk, part });
        const description = metadata?.decoderConfig?.description;
        if (description) headers[part] = bytesOf(description);
      },
      error: fail,
    });
    created.configure(encoderConfig);
    return created;
  };
  const deadline = performance.now() + TIMEOUT_MS;
  const pause = async () => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    checkCancelled();
    if (failure) throw failure;
    if (performance.now() > deadline) throw new Error("encoding the start took too long");
  };
  /** Waits for a flush without missing an error, a cancel or the deadline. */
  const finish = async (flushed: Promise<void>, meanwhile: () => Promise<void>) => {
    let done = false;
    flushed.then(
      () => (done = true),
      (error: Error) => fail(error),
    );
    while (!done) {
      await meanwhile();
      await pause();
    }
    await meanwhile();
  };
  const encodeWaiting = async () => {
    for (let frame = waiting.shift(); frame; frame = waiting.shift()) {
      try {
        if (!encoder || count - firstFrames.at(-1)! >= restartAfter) {
          if (encoder) {
            await finish(encoder.flush(), async () => {});
            encoder.close();
          }
          encoder = startEncoder();
        }
        const picture = await withTrueColours(frame);
        try {
          encoder.encode(picture, { keyFrame: count === firstFrames.at(-1) });
        } finally {
          picture.close();
        }
        count++;
      } finally {
        frame.close();
      }
      while (encoder.encodeQueueSize > MAX_WAITING) await pause();
    }
  };

  try {
    decoder.configure(config);
    for (const packet of before) {
      decoder.decode(packet.toEncodedVideoChunk());
      while (decoder.decodeQueueSize > MAX_WAITING) {
        await encodeWaiting();
        await pause();
      }
      await encodeWaiting();
    }
    await finish(decoder.flush(), encodeWaiting);
    if (!encoder) throw new Error("the decoder gave no frames");
    await finish((encoder as VideoEncoder).flush(), async () => {});
  } finally {
    waiting.forEach((frame) => frame.close());
    if (decoder.state !== "closed") decoder.close();
    if (encoder && (encoder as VideoEncoder).state !== "closed") (encoder as VideoEncoder).close();
  }
  if (count !== shown.length || chunks.length !== shown.length) {
    throw new Error(`encoded ${chunks.length} of ${shown.length} frames`);
  }
  return headers.map((header, part) =>
    toPiece(
      chunks.filter((entry) => entry.part === part).map((entry) => entry.chunk),
      firstFrames[part]!,
      header,
    ),
  );
}

function toPiece(
  chunks: readonly EncodedVideoChunk[],
  firstFrame: number,
  header: Uint8Array | null,
): Piece {
  if (chunks[0]?.type !== "key") throw new Error("the encoder didn't start with a keyframe");
  // Only the order of the encoder's times counts: Firefox gives every frame the time of the next one.
  const times = chunks.map((chunk) => chunk.timestamp).sort((a, b) => a - b);
  const samples = chunks.map((chunk) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    return { nals: splitNals(data), frame: firstFrame + times.indexOf(chunk.timestamp) };
  });
  if (new Set(times).size !== times.length) throw new Error("the encoder repeated a time");
  // The ones in the data first: Firefox's separate header has a byte too many.
  const find = (type: number) => samples[0]!.nals.find((nal) => nalType(nal) === type);
  const [sps, pps] = [find(NAL_SPS), find(NAL_PPS)];
  const sets = sps && pps ? { sps, pps } : header && readAvcC(header);
  if (!sets) throw new Error("the encoder gave no header");
  const isPicture = (nal: Uint8Array) => nalType(nal) === NAL_SLICE || nalType(nal) === NAL_IDR;
  const pictures = samples.map(({ nals, frame }) => ({ nals: nals.filter(isPicture), frame }));
  if (pictures.some(({ nals }) => nals.length === 0))
    throw new Error("the encoder left out a frame");
  if (!pictures[0]!.nals.every((nal) => nalType(nal) === NAL_IDR)) {
    throw new Error("the encoder's first frame depends on others");
  }
  return { sets, samples: pictures };
}

/**
 * Firefox can give decoded frames as RGB, which its encoder then turns back into YUV with another formula
 * than the decoder used: the picture gets a tint. The decoder uses the HD one (BT.709) whatever the video
 * says (2026-12-31), so this reverses exactly that. Other frames are used as they are.
 */
async function withTrueColours(frame: VideoFrame): Promise<VideoFrame> {
  const { format, displayWidth: width, displayHeight: height } = frame;
  if (!format || !/^(RGB|BGR)/.test(format)) return frame.clone();
  const rgb = new Uint8Array(frame.allocationSize());
  const [{ offset, stride }] = (await frame.copyTo(rgb)) as [PlaneLayout];
  const [red, blue] = format.startsWith("BGR") ? [2, 0] : [0, 2];
  const [kr, kb] = [0.2126, 0.0722];
  const kg = 1 - kr - kb;
  const toLuma = 219 / 255;
  const toU = 224 / 255 / (2 * (1 - kb));
  const toV = 224 / 255 / (2 * (1 - kr));
  const yuv = new Uint8Array((width * height * 3) / 2);
  const uAt = width * height;
  const vAt = uAt + uAt / 4;
  for (let y = 0, out = 0; y < height; y++) {
    for (let x = 0, at = offset + y * stride; x < width; x++, at += 4) {
      const luma = kr * rgb[at + red]! + kg * rgb[at + 1]! + kb * rgb[at + blue]!;
      yuv[out++] = 16.5 + toLuma * luma;
    }
  }
  // One colour for every 2x2 pixels.
  for (let y = 0, out = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2, out++) {
      const at = offset + y * stride + x * 4;
      const mean = (channel: number) =>
        (rgb[at + channel]! +
          rgb[at + 4 + channel]! +
          rgb[at + stride + channel]! +
          rgb[at + stride + 4 + channel]!) /
        4;
      const [r, g, b] = [mean(red), mean(1), mean(blue)];
      const luma = kr * r + kg * g + kb * b;
      yuv[uAt + out] = 128.5 + toU * (b - luma);
      yuv[vAt + out] = 128.5 + toV * (r - luma);
    }
  }
  return new VideoFrame(yuv, {
    format: "I420",
    codedWidth: width,
    codedHeight: height,
    timestamp: frame.timestamp,
    colorSpace: frame.colorSpace,
  });
}

const toMicroseconds = (seconds: number) => Math.round(seconds * 1e6);

function bytesOf(data: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
}

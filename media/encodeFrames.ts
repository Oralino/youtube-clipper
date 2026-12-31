import { EncodedPacket } from "mediabunny";
import {
  NAL_IDR,
  NAL_PPS,
  NAL_SLICE,
  NAL_SPS,
  nalType,
  type ParameterSets,
  readAvcC,
  splitNals,
} from "../lib/h264.ts";

export interface EncodeOptions {
  encoder: VideoEncoderConfig;
  /** Makes the picture to encode from a decoded frame, as a new frame with the same time. */
  picture: (frame: VideoFrame) => VideoFrame | Promise<VideoFrame>;
  /** Starts a new encoder after this many frames; Infinity for never (see steadyEncoder.ts). */
  restartAfter: number;
  /** A keyframe at least this often, in frames. */
  keyEvery: number;
  /** Gives up as soon as it looks like taking longer than this. */
  maxMs: number;
  checkCancelled: () => void;
  onProgress?: (progress: number) => void;
}

/** What one encoder made. */
export interface EncodedRun {
  header: Uint8Array | null;
  /** In decoding order, starting with a keyframe; `frame` is the place in `shown`. */
  samples: { data: Uint8Array; key: boolean; frame: number }[];
}

// Decoders have few pictures to give out, and stop (or crash, in Chrome) when they aren't returned.
const MAX_WAITING = 4;
// Encoding a frame takes about this many times as long as decoding one.
const ENCODE_COST = 4;
const STALL_MS = 30_000;
// Long enough to tell the encoder's speed, counted from its first frame: decoding up to there takes a while too.
const TRIAL_MS = 4000;
// Codecs say when they're done with something; this is only for when they don't.
const CHECK_MS = 100;

/**
 * Decodes `packets` and encodes the ones in `shown` (sorted by time, one unbroken stretch) again, for
 * cleanStart and upscaleClip. Waits for the codecs' own events, because browsers slow timers down to a
 * second or more in a hidden tab. Rejects unless every frame came out.
 */
export async function encodeFrames(
  packets: readonly EncodedPacket[],
  shown: readonly EncodedPacket[],
  config: VideoDecoderConfig,
  options: EncodeOptions,
): Promise<EncodedRun[]> {
  const { checkCancelled, restartAfter, keyEvery, maxMs } = options;
  if (!(await VideoEncoder.isConfigSupported(options.encoder)).supported) {
    throw new Error(`no ${options.encoder.codec} encoder for this size`);
  }
  // Half a millisecond more, because frames are much further apart.
  const from = toMicroseconds(shown[0]!.timestamp) - 500;
  const to = toMicroseconds(shown.at(-1)!.timestamp) + 500;
  const waiting: VideoFrame[] = [];
  const runs: { first: number; header: Uint8Array | null; chunks: Chunk[] }[] = [];
  let failure: Error | null = null;
  let encoder: VideoEncoder | null = null;
  let count = 0;
  let encoded = 0;
  let skipped = 0;
  let wake = () => {};
  // Frames outside the clip are only decoded, which is quicker, but at 4K it still takes seconds.
  const outside = packets.length - shown.length;
  const report = () =>
    options.onProgress?.(
      (skipped + encoded * ENCODE_COST) / (outside + shown.length * ENCODE_COST),
    );
  const fail = (error: Error) => {
    failure ??= error;
    wake();
  };

  const decoder = new VideoDecoder({
    output: (frame) => {
      if (frame.timestamp >= from && frame.timestamp <= to) waiting.push(frame);
      else {
        frame.close();
        skipped++;
        report();
      }
      wake();
    },
    error: fail,
  });
  decoder.ondequeue = () => wake();
  const startEncoder = () => {
    const run = { first: count, header: null as Uint8Array | null, chunks: [] as Chunk[] };
    runs.push(run);
    const created = new VideoEncoder({
      output: (chunk, metadata) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        run.chunks.push({ data, key: chunk.type === "key", time: chunk.timestamp });
        const description = metadata?.decoderConfig?.description;
        if (description) run.header = bytesOf(description);
        encoded++;
        lastOutput = performance.now();
        firstOutput ??= lastOutput;
        report();
        wake();
      },
      error: fail,
    });
    created.ondequeue = () => wake();
    created.configure(options.encoder);
    return created;
  };

  const started = performance.now();
  let lastOutput = started;
  let firstOutput: number | null = null;
  const check = () => {
    checkCancelled();
    if (failure) throw failure;
    const now = performance.now();
    if (now - lastOutput > STALL_MS) throw new Error("the encoder stopped");
    const encoding = firstOutput === null ? 0 : now - firstOutput;
    const left = encoding > TRIAL_MS ? (encoding / encoded) * (shown.length - encoded) : 0;
    if (now - started + left > maxMs) throw new Error("encoding takes too long here");
  };
  const pause = async () => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CHECK_MS);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    check();
  };
  /** Waits for a flush without missing an error or a cancel. */
  const finish = async (flushed: Promise<void>, meanwhile?: () => Promise<void>) => {
    let done = false;
    flushed.then(() => {
      done = true;
      wake();
    }, fail);
    while (!done) {
      await meanwhile?.();
      if (!done) await pause();
    }
    await meanwhile?.();
  };
  const encodeWaiting = async () => {
    for (let frame = waiting.shift(); frame; frame = waiting.shift()) {
      try {
        check();
        if (!encoder || count - runs.at(-1)!.first >= restartAfter) {
          if (encoder) {
            await finish(encoder.flush());
            encoder.close();
          }
          encoder = startEncoder();
        }
        const picture = await options.picture(frame);
        try {
          encoder.encode(picture, { keyFrame: (count - runs.at(-1)!.first) % keyEvery === 0 });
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
    for (const packet of packets) {
      check();
      decoder.decode(packet.toEncodedVideoChunk());
      await encodeWaiting();
      while (decoder.decodeQueueSize > MAX_WAITING) {
        await pause();
        await encodeWaiting();
      }
    }
    await finish(decoder.flush(), encodeWaiting);
    if (!encoder) throw new Error("the decoder gave no frames");
    await finish((encoder as VideoEncoder).flush());
  } finally {
    waiting.forEach((frame) => frame.close());
    if (decoder.state !== "closed") decoder.close();
    if (encoder && (encoder as VideoEncoder).state !== "closed") (encoder as VideoEncoder).close();
  }
  if (failure) throw failure as Error;
  if (count !== shown.length || encoded !== shown.length) {
    throw new Error(`encoded ${encoded} of ${shown.length} frames`);
  }
  return runs.map(({ first, header, chunks }) => {
    if (!chunks[0]?.key) throw new Error("the encoder didn't start with a keyframe");
    // Only the order of the encoder's times counts: Firefox gives every frame the time of the next one.
    const times = chunks.map((chunk) => chunk.time).sort((a, b) => a - b);
    const places = new Map(times.map((time, index) => [time, first + index]));
    if (places.size !== times.length) throw new Error("the encoder repeated a time");
    const samples = chunks.map(({ data, key, time }) => ({ data, key, frame: places.get(time)! }));
    return { header, samples };
  });
}

interface Chunk {
  data: Uint8Array;
  key: boolean;
  time: number;
}

/** An H.264 run with its header apart from the pictures. */
export interface AvcRun {
  sets: ParameterSets;
  samples: { nals: Uint8Array[]; key: boolean; frame: number }[];
}

/** Takes the header out of an H.264 run, so cleanStart and upscaleClip can give it the right colours. */
export function toAvcRun({ header, samples }: EncodedRun): AvcRun {
  const split = samples.map(({ data, ...rest }) => ({ ...rest, nals: splitNals(data) }));
  // The ones in the data first: Firefox's separate header has a byte too many.
  const find = (type: number) => split[0]!.nals.find((nal) => nalType(nal) === type);
  const [sps, pps] = [find(NAL_SPS), find(NAL_PPS)];
  const sets = sps && pps ? { sps, pps } : header && readAvcC(header);
  if (!sets) throw new Error("the encoder gave no header");
  const isPicture = (nal: Uint8Array) => nalType(nal) === NAL_SLICE || nalType(nal) === NAL_IDR;
  const pictures = split.map((sample) => ({ ...sample, nals: sample.nals.filter(isPicture) }));
  if (pictures.some(({ nals }) => nals.length === 0)) {
    throw new Error("the encoder left out a frame");
  }
  if (pictures.some(({ key, nals }) => key && nals.some((nal) => nalType(nal) !== NAL_IDR))) {
    throw new Error("the encoder's keyframe depends on others");
  }
  return { sets, samples: pictures };
}

/** The frame rate of `shown` (sorted by time), kept to what YouTube has: a frame can lack its length. */
export function frameRateOf(shown: readonly EncodedPacket[]): number {
  const last = shown.at(-1)!;
  const seconds = last.timestamp + last.duration - shown[0]!.timestamp;
  return seconds > 0 ? Math.min(Math.max(shown.length / seconds, 1), 60) : 60;
}

const toMicroseconds = (seconds: number) => Math.round(seconds * 1e6);

export function bytesOf(data: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
}

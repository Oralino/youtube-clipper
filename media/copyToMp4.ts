import {
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  WEBM,
} from "mediabunny";
import type { CopyJob } from "../lib/streamCapture.ts";
import {
  buildGroupBlob,
  groupStreamRuns,
  trimEnd,
  type RawCapturedTrack,
  type StreamGroup,
} from "../lib/streamPieces.ts";
import { cleanStart } from "./cleanStart.ts";
import type { CopyConversion } from "./conversionMessages.ts";
import { upscaleClip } from "./upscaleClip.ts";

const EPS = 1e-4;
const MAX_GAP_S = 0.05;
const MAX_SELECTED_BYTES = 1_500_000_000;
const TICK = 1 / 57600;
const MAX_REORDER_LOOKAHEAD_S = 2;
const MAX_REORDER_PACKETS = 64;

type CopyVideoCodec = "avc" | "av1" | "vp9";

interface SelectedVideo {
  codec: CopyVideoCodec;
  config: VideoDecoderConfig;
  packets: EncodedPacket[];
  bytes: number;
}

interface SelectedAudio {
  config: AudioDecoderConfig;
  packets: EncodedPacket[];
  bytes: number;
}

function isCopyVideoCodec(codec: string | null): codec is CopyVideoCodec {
  return codec === "avc" || codec === "av1" || codec === "vp9";
}

/**
 * Verifies selected packets have no duplicates, overlaps, or gaps > 0.05 s over `[start, end]`,
 * allowing the last packet to end up to `endGap` before `end`. Returns an error reason, or null if clean.
 */
function validatePackets(
  packets: readonly EncodedPacket[],
  start: number,
  end: number,
  endGap: number,
  container: "mp4" | "webm",
): string | null {
  if (packets.length === 0) return "no packets in clip range";

  const ordered = packets
    .map((packet) => ({ start: packet.timestamp, end: packet.timestamp + packet.duration }))
    .sort((a, b) => a.start - b.start);

  const first = ordered[0];
  if (!first) return "no packets in clip range";

  // WebM timestamps are rounded to whole milliseconds, which can create ~1 ms apparent overlap
  // against nominal frame duration; tolerate 2 ms for WebM and 1 ms for MP4.
  const overlapTol = container === "webm" ? 0.002 : 0.001;
  let maxEnd = first.end;
  if (first.end < first.start) return `negative packet duration at ${first.start}`;

  let prev = first;
  for (let i = 1; i < ordered.length; i++) {
    const curr = ordered[i]!;
    if (curr.end < curr.start) return `negative packet duration at ${curr.start}`;
    if (curr.start - prev.start <= 1e-6) {
      return `duplicate packet timestamp at ${curr.start.toFixed(4)}s`;
    }
    if (curr.start < maxEnd - overlapTol) {
      return `overlapping packets at ${curr.start.toFixed(4)}s (previous ends at ${maxEnd.toFixed(4)}s)`;
    }
    if (curr.end > maxEnd) maxEnd = curr.end;
    prev = curr;
  }

  if (first.start > start + MAX_GAP_S) {
    return `starts at ${first.start.toFixed(3)}s (after ${start.toFixed(3)}s)`;
  }

  // Stop checking gaps once the clip end is covered: B-frames can force a reference frame past `end`
  // whose intervening B-frames were excluded, creating a harmless gap strictly after `end`.
  let covered = first.end;
  for (let i = 1; i < ordered.length; i++) {
    const curr = ordered[i]!;
    if (covered >= end - endGap) break;
    if (curr.start > covered + MAX_GAP_S) {
      return `gap from ${covered.toFixed(3)}s to ${curr.start.toFixed(3)}s`;
    }
    if (curr.end > covered) covered = curr.end;
  }

  if (covered < end - endGap) {
    return `ends at ${covered.toFixed(3)}s (before ${end.toFixed(3)}s)`;
  }
  return null;
}

/**
 * Selects the video packets covering `[start, end]` from one candidate group, starting at the last
 * keyframe at or before `start` and reading in decode order through the last packet before `end`.
 */
async function readVideoGroup(
  group: StreamGroup,
  { start, end, endGap }: CopyJob,
  checkCancelled: () => void,
  registerInput: (input: Input) => void,
  unregisterInput: (input: Input) => void,
): Promise<{ ok: true; value: SelectedVideo } | { ok: false; reason: string }> {
  if (group.pieces.size === 0) return { ok: false, reason: "no video pieces captured" };

  const input = new Input({ source: new BlobSource(buildGroupBlob(group)), formats: [MP4, WEBM] });
  registerInput(input);
  try {
    const track = await input.getPrimaryVideoTrack();
    checkCancelled();
    if (!track) return { ok: false, reason: "no video track in captured stream" };

    const codec = await track.getCodec();
    checkCancelled();
    if (!isCopyVideoCodec(codec)) {
      return { ok: false, reason: `unsupported video codec: ${String(codec)}` };
    }

    const config = await track.getDecoderConfig();
    checkCancelled();
    if (!config) return { ok: false, reason: "missing video decoder config" };

    const sink = new EncodedPacketSink(track);
    const keyPacket = await sink.getKeyPacket(start + EPS);
    checkCancelled();
    if (!keyPacket) return { ok: false, reason: "no keyframe at or before clip start" };

    const raw: EncodedPacket[] = [];
    let bytes = 0;
    let consecutivePastEnd = 0;
    for await (const packet of sink.packets(keyPacket)) {
      checkCancelled();
      if (packet.timestamp >= end - EPS) {
        if (packet.type === "key") break;
        if (packet.timestamp >= end + MAX_REORDER_LOOKAHEAD_S) break;
        consecutivePastEnd++;
        if (consecutivePastEnd > MAX_REORDER_PACKETS) break;
      } else {
        consecutivePastEnd = 0;
      }
      bytes += packet.data.byteLength;
      if (bytes > MAX_SELECTED_BYTES) {
        throw new Error("selected clip data exceeds 1.5 GB limit");
      }
      raw.push(packet);
    }

    const lastIdx = raw.findLastIndex((packet) => packet.timestamp < end - EPS);
    if (lastIdx < 0) return { ok: false, reason: "no video packets in clip range" };

    const packets = raw.slice(0, lastIdx + 1);
    const reason = validatePackets(packets, start, end, endGap, group.container);
    if (reason) return { ok: false, reason: `video ${reason}` };

    let keptBytes = 0;
    for (const packet of packets) keptBytes += packet.data.byteLength;
    return { ok: true, value: { codec, config, packets, bytes: keptBytes } };
  } finally {
    unregisterInput(input);
    input.dispose();
  }
}

/**
 * Selects AAC audio packets covering `[start, end]` from one candidate group, starting at the
 * packet containing `start`. Rejects non-AAC audio so callers fall back to recording.
 */
async function readAudioGroup(
  group: StreamGroup,
  { start, end, endGap }: CopyJob,
  usedBytes: number,
  checkCancelled: () => void,
  registerInput: (input: Input) => void,
  unregisterInput: (input: Input) => void,
): Promise<{ ok: true; value: SelectedAudio } | { ok: false; reason: string }> {
  if (group.pieces.size === 0) return { ok: false, reason: "no audio pieces captured" };

  const input = new Input({ source: new BlobSource(buildGroupBlob(group)), formats: [MP4, WEBM] });
  registerInput(input);
  try {
    const track = await input.getPrimaryAudioTrack();
    checkCancelled();
    if (!track) return { ok: false, reason: "no audio track in captured stream" };

    const codec = await track.getCodec();
    checkCancelled();
    if (codec !== "aac") {
      return { ok: false, reason: `non-AAC audio (${String(codec)})` };
    }

    const config = await track.getDecoderConfig();
    checkCancelled();
    if (!config) return { ok: false, reason: "missing audio decoder config" };

    const sink = new EncodedPacketSink(track);
    let firstPacket = await sink.getPacket(start + EPS);
    checkCancelled();
    if (!firstPacket) {
      firstPacket = await sink.getFirstPacket();
      checkCancelled();
    } else if (firstPacket.timestamp + firstPacket.duration <= start - EPS) {
      firstPacket = await sink.getNextPacket(firstPacket);
      checkCancelled();
    }
    if (!firstPacket) return { ok: false, reason: "no audio packets captured" };

    const packets: EncodedPacket[] = [];
    let bytes = 0;
    for await (const packet of sink.packets(firstPacket)) {
      checkCancelled();
      if (packet.timestamp >= end - EPS) break;
      bytes += packet.data.byteLength;
      if (usedBytes + bytes > MAX_SELECTED_BYTES) {
        throw new Error("selected clip data exceeds 1.5 GB limit");
      }
      packets.push(packet);
    }

    const reason = validatePackets(packets, start, end, endGap, group.container);
    if (reason) return { ok: false, reason: `audio ${reason}` };

    return { ok: true, value: { config, packets, bytes } };
  } finally {
    unregisterInput(input);
    input.dispose();
  }
}

/**
 * Puts captured YouTube stream pieces into an exact `start`→`end` MP4, without encoding more than the start
 * (cleanStart), or upscaled when `job.upscale` is set (upscaleClip; the sound is copied then too).
 * Used directly in Chrome and from `entrypoints/background.ts` (via `copyInBackground`) in Firefox.
 * Throws on any gap, duplicate/overlap, missing size, or non-AAC audio so the caller records instead.
 */
export function copyToMp4(
  job: CopyJob,
  onProgress: (progress: number) => void = () => {},
): CopyConversion {
  let cancelled = false;
  const activeInputs = new Set<Input>();
  let activeOutput: Output | null = null;

  const checkCancelled = () => {
    if (cancelled) throw new Error("cancelled");
  };
  const registerInput = (input: Input) => {
    activeInputs.add(input);
  };
  const unregisterInput = (input: Input) => {
    activeInputs.delete(input);
  };

  let setComplete = () => {};
  const complete = new Promise<void>((resolve) => (setComplete = resolve));

  const result = (async () => {
    checkCancelled();
    if (!Number.isFinite(job.start) || !Number.isFinite(job.end) || job.end <= job.start) {
      throw new Error(`invalid clip range (${job.start}..${job.end})`);
    }
    if (!job.size || job.size.width <= 0 || job.size.height <= 0) {
      throw new Error("missing target video size");
    }
    if (job.tracks.length === 0) {
      throw new Error("nothing captured");
    }

    // Everything captured is read into memory, so its size counts too, not only the clip's.
    const captured = job.tracks
      .flatMap((track) => track.runs)
      .reduce((sum, run) => sum + run.size, 0);
    if (captured > MAX_SELECTED_BYTES)
      throw new Error("the captured data exceeds the 1.5 GB limit");

    const rawTracks: RawCapturedTrack[] = [];
    for (const track of job.tracks) {
      const runs: Uint8Array<ArrayBuffer>[] = [];
      for (const blob of track.runs) {
        checkCancelled();
        runs.push(new Uint8Array(await blob.arrayBuffer()));
      }
      rawTracks.push({ type: track.type, runs });
    }
    checkCancelled();

    const groups = groupStreamRuns(rawTracks);
    const videoGroups = groups.filter((g) => g.kind === "video");
    const audioGroups = groups.filter((g) => g.kind === "audio");
    if (videoGroups.length === 0 && audioGroups.length === 0) {
      throw new Error("nothing captured");
    }
    if (videoGroups.length === 0) {
      throw new Error("no video captured");
    }

    const matchingVideo = videoGroups.filter(
      (g) =>
        g.size !== null && g.size.width === job.size.width && g.size.height === job.size.height,
    );
    if (matchingVideo.length === 0) {
      throw new Error(`missing video size ${job.size.width}x${job.size.height}`);
    }
    // Two versions of one size: there's no telling which of them is the quality that was asked for.
    if (matchingVideo.length > 1) throw new Error("several versions of the video captured");
    if (audioGroups.length === 0) {
      throw new Error("no audio captured");
    }

    let video: SelectedVideo | null = null;
    let videoReason = "nothing captured";
    for (const group of matchingVideo) {
      checkCancelled();
      const attempt = await readVideoGroup(
        group,
        job,
        checkCancelled,
        registerInput,
        unregisterInput,
      );
      if (attempt.ok) {
        video = attempt.value;
        break;
      }
      videoReason = attempt.reason;
    }
    if (!video) throw new Error(videoReason);

    let audio: SelectedAudio | null = null;
    let audioReason = "no audio captured";
    for (const group of audioGroups) {
      checkCancelled();
      const attempt = await readAudioGroup(
        group,
        job,
        video.bytes,
        checkCancelled,
        registerInput,
        unregisterInput,
      );
      if (attempt.ok) {
        audio = attempt.value;
        break;
      }
      audioReason = attempt.reason;
    }
    if (!audio) throw new Error(audioReason);

    checkCancelled();
    setComplete();
    if (job.upscale) {
      const clip = { start: job.start, end: job.end, size: job.upscale };
      const large = await upscaleClip(
        video.packets,
        video.config,
        clip,
        checkCancelled,
        onProgress,
      );
      video = { ...video, codec: "avc", ...large };
    } else if (video.codec !== "av1") {
      // A start between keyframes gets a keyframe of its own there. AV1, and the others when that fails,
      // keep the frames since the last one, hidden.
      try {
        const { codec, packets, config } = video;
        const clean = await cleanStart(
          codec,
          packets,
          config,
          job.start,
          checkCancelled,
          onProgress,
        );
        if (clean) video = { ...video, ...clean };
      } catch (error) {
        checkCancelled();
        console.warn(
          "[Clipper for YouTube] Couldn't encode the clip's start; it has hidden frames:",
          error,
        );
      }
    }
    checkCancelled();

    const target = new BufferTarget();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });
    activeOutput = output;

    const videoSource = new EncodedVideoPacketSource(video.codec);
    const audioSource = new EncodedAudioPacketSource("aac");
    output.addVideoTrack(videoSource);
    output.addAudioTrack(audioSource);
    await output.start();
    checkCancelled();

    const { packets: videoPackets, config: videoConfig } = video;

    // Frames before `start` exist only so the decoder can reconstruct frames at `start`: squeeze
    // them into one tick (1/57600 s) each ending at 0 because Firefox ignores the edit list.
    const times = videoPackets.map((packet) => packet.timestamp).sort((a, b) => a - b);
    const hiddenTs = times.filter((ts) => ts < job.start - EPS);
    const rank = new Map(hiddenTs.map((ts, index) => [ts, index]));
    // The same for the few after `end` that the last ones are made from.
    const length = job.end - job.start;
    const lateRank = new Map(
      times.filter((ts) => ts >= job.end - EPS).map((ts, index) => [ts, index]),
    );

    const placeVideo = (packet: EncodedPacket) => {
      const hiddenIndex = rank.get(packet.timestamp);
      if (hiddenIndex !== undefined) {
        return { timestamp: (hiddenIndex - hiddenTs.length) * TICK, duration: TICK };
      }
      const lateIndex = lateRank.get(packet.timestamp);
      if (lateIndex !== undefined) return { timestamp: length + lateIndex * TICK, duration: TICK };
      return { timestamp: Math.max(0, packet.timestamp - job.start) };
    };

    const feedVideo = async () => {
      let first = true;
      for (const packet of videoPackets) {
        checkCancelled();
        await videoSource.add(
          packet.clone(placeVideo(packet)),
          first ? { decoderConfig: videoConfig } : undefined,
        );
        first = false;
      }
      videoSource.close();
    };

    const feedAudio = async () => {
      let first = true;
      for (const packet of audio.packets) {
        checkCancelled();
        await audioSource.add(
          packet.clone({ timestamp: packet.timestamp - job.start }),
          first ? { decoderConfig: audio.config } : undefined,
        );
        first = false;
      }
      audioSource.close();
    };

    await Promise.all([feedVideo(), feedAudio()]);
    checkCancelled();
    await output.finalize();
    checkCancelled();
    activeOutput = null;

    if (!target.buffer) throw new Error("the copy produced no file");
    const mp4 = new Uint8Array(target.buffer);
    trimEnd(mp4, job.end - job.start);
    return new Blob([mp4], { type: "video/mp4" });
  })().catch((error: unknown) => {
    if (cancelled) throw new Error("cancelled");
    throw error;
  });

  return {
    result,
    complete,
    cancel: () => {
      cancelled = true;
      for (const input of activeInputs) input.dispose();
      activeInputs.clear();
      void activeOutput?.cancel().catch(() => {});
    },
  };
}

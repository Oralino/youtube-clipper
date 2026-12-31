import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
} from "mediabunny";
import { describe, expect, it } from "vitest";
import { buildGroupBlob, groupStreamRuns } from "../lib/streamPieces.ts";
import { copyToMp4 } from "./copyToMp4.ts";

// Minimal valid avcC box (Baseline Profile 42 00 1E, lengthSizeMinusOne=3, empty SPS/PPS).
const FAKE_AVCC = new Uint8Array([0x01, 0x42, 0x00, 0x1e, 0xff, 0xe0, 0x00]);
// Minimal AAC-LC 48kHz stereo AudioSpecificConfig (0x11 0x90).
const FAKE_AAC_ASC = new Uint8Array([0x11, 0x90]);

async function makeFragmentedAvcMp4(
  width: number,
  height: number,
  timestamps: number[],
  duration = 0.04,
): Promise<Blob> {
  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 0.2 }),
    target,
  });
  const source = new EncodedVideoPacketSource("avc");
  output.addVideoTrack(source);
  await output.start();
  let first = true;
  for (let i = 0; i < timestamps.length; i++) {
    const type = i === 0 || i % 5 === 0 ? "key" : "delta";
    const packet = new EncodedPacket(
      new Uint8Array([0, 0, 0, 2, 0x65, i & 0xff]),
      type,
      timestamps[i]!,
      duration,
    );
    await source.add(
      packet,
      first
        ? {
            decoderConfig: {
              codec: "avc1.42001E",
              codedWidth: width,
              codedHeight: height,
              description: FAKE_AVCC,
            },
          }
        : undefined,
    );
    first = false;
  }
  source.close();
  await output.finalize();
  return new Blob([target.buffer!], { type: "video/mp4" });
}

async function makeFragmentedAudioMp4(
  codec: "aac" | "opus",
  timestamps: number[],
  duration = 0.02,
): Promise<Blob> {
  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 0.2 }),
    target,
  });
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  await output.start();
  let first = true;
  for (const ts of timestamps) {
    const packet = new EncodedPacket(new Uint8Array([0xde, 0xad, 0xbe, 0xef]), "key", ts, duration);
    await source.add(
      packet,
      first
        ? {
            decoderConfig:
              codec === "aac"
                ? {
                    codec: "mp4a.40.2",
                    numberOfChannels: 2,
                    sampleRate: 48000,
                    description: FAKE_AAC_ASC,
                  }
                : {
                    codec: "opus",
                    numberOfChannels: 2,
                    sampleRate: 48000,
                  },
          }
        : undefined,
    );
    first = false;
  }
  source.close();
  await output.finalize();
  return new Blob([target.buffer!], { type: "audio/mp4" });
}

async function makeVp9Webm(
  width: number,
  height: number,
  timestamps: number[],
  duration = 0.04,
): Promise<Blob> {
  const target = new BufferTarget();
  const output = new Output({
    format: new WebMOutputFormat(),
    target,
  });
  const source = new EncodedVideoPacketSource("vp9");
  output.addVideoTrack(source);
  await output.start();
  let first = true;
  for (let i = 0; i < timestamps.length; i++) {
    const type = i === 0 || i % 10 === 0 ? "key" : "delta";
    const packet = new EncodedPacket(
      new Uint8Array([0x82, 0x49, 0x83, 0x42, i & 0xff]),
      type,
      timestamps[i]!,
      duration,
    );
    await source.add(
      packet,
      first
        ? {
            decoderConfig: {
              codec: "vp09.00.10.08",
              codedWidth: width,
              codedHeight: height,
            },
          }
        : undefined,
    );
    first = false;
  }
  source.close();
  await output.finalize();
  return new Blob([target.buffer!], { type: "video/webm" });
}

function range(start: number, count: number, step: number): number[] {
  return Array.from({ length: count }, (_, i) => +(start + i * step).toFixed(6));
}

describe("copyToMp4", () => {
  it("fails when nothing is captured", async () => {
    const { result } = copyToMp4({
      tracks: [],
      start: 0,
      end: 1,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    });
    await expect(result).rejects.toThrow(/nothing captured/i);
  });

  it("fails when captured video does not match requested size", async () => {
    const video = await makeFragmentedAvcMp4(640, 360, range(0, 50, 0.04));
    const audio = await makeFragmentedAudioMp4("aac", range(0, 100, 0.02));
    const { result } = copyToMp4({
      tracks: [
        { type: 'video/mp4; codecs="avc1.42001E"', runs: [video] },
        { type: 'audio/mp4; codecs="mp4a.40.2"', runs: [audio] },
      ],
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 1920, height: 1080 },
    });
    await expect(result).rejects.toThrow(/1920x1080/);
  });

  it("fails on a gap larger than 0.05 s inside [start, end] when a fragment is missing", async () => {
    const full = await makeFragmentedAvcMp4(640, 360, range(0, 50, 0.04));
    const bytes = new Uint8Array(await full.arrayBuffer());
    const [group] = groupStreamRuns([{ type: 'video/mp4; codecs="avc1.42001E"', runs: [bytes] }]);
    const keys = [...group!.pieces.keys()].sort((a, b) => (a < b ? -1 : 1));
    // Drop a middle fragment so there is a real ~0.2 s gap inside [0.2, 1.5].
    const middleKey = keys[Math.floor(keys.length / 2)]!;
    group!.pieces.delete(middleKey);
    const gappedVideo = buildGroupBlob(group!);

    const audio = await makeFragmentedAudioMp4("aac", range(0, 100, 0.02));
    const { result } = copyToMp4({
      tracks: [
        { type: 'video/mp4; codecs="avc1.42001E"', runs: [gappedVideo] },
        { type: 'audio/mp4; codecs="mp4a.40.2"', runs: [audio] },
      ],
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    });
    await expect(result).rejects.toThrow(/gap/i);
  });

  it("fails when media ends more than 0.05 s before end, and allows ending within 0.05 s", async () => {
    // Ends at 1.48 s (0.02 s before 1.50 s -> allowed; 0.12 s before 1.60 s -> rejected).
    const video = await makeFragmentedAvcMp4(640, 360, range(0, 37, 0.04));
    const audio = await makeFragmentedAudioMp4("aac", range(0, 75, 0.02));
    const tracks = [
      { type: 'video/mp4; codecs="avc1.42001E"', runs: [video] },
      { type: 'audio/mp4; codecs="mp4a.40.2"', runs: [audio] },
    ];

    const ok = await copyToMp4({
      tracks,
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    }).result;
    expect(ok.size).toBeGreaterThan(200);

    await expect(
      copyToMp4({
        tracks,
        start: 0.2,
        end: 1.6,
        endGap: 0.05,
        size: { width: 640, height: 360 },
      }).result,
    ).rejects.toThrow(/ends at/i);

    // Up to the end of a video, where the picture stopped a little before the sound.
    const late = copyToMp4({
      tracks,
      start: 0.2,
      end: 1.6,
      endGap: 0.5,
      size: { width: 640, height: 360 },
    });
    expect((await late.result).size).toBeGreaterThan(200);
  });

  it("fails on non-AAC audio", async () => {
    const video = await makeFragmentedAvcMp4(640, 360, range(0, 50, 0.04));
    const audio = await makeFragmentedAudioMp4("opus", range(0, 100, 0.02));
    const { result } = copyToMp4({
      tracks: [
        { type: 'video/mp4; codecs="avc1.42001E"', runs: [video] },
        { type: 'audio/mp4; codecs="opus"', runs: [audio] },
      ],
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    });
    await expect(result).rejects.toThrow(/non-AAC/i);
  });

  it("fails on duplicate packet timestamps", async () => {
    const ts = [...range(0, 20, 0.04), 0.76, ...range(0.8, 25, 0.04)];
    const video = await makeFragmentedAvcMp4(640, 360, ts);
    const audio = await makeFragmentedAudioMp4("aac", range(0, 100, 0.02));
    const { result } = copyToMp4({
      tracks: [
        { type: 'video/mp4; codecs="avc1.42001E"', runs: [video] },
        { type: 'audio/mp4; codecs="mp4a.40.2"', runs: [audio] },
      ],
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    });
    await expect(result).rejects.toThrow(/duplicate|overlapping/i);
  });

  it("copies synthetic VP9 WebM + AAC and rejects when cancelled", async () => {
    const video = await makeVp9Webm(640, 360, range(0, 50, 0.04));
    const audio = await makeFragmentedAudioMp4("aac", range(0, 100, 0.02));
    const job = {
      tracks: [
        { type: 'video/webm; codecs="vp9"', runs: [video] },
        { type: 'audio/mp4; codecs="mp4a.40.2"', runs: [audio] },
      ],
      start: 0.2,
      end: 1.5,
      endGap: 0.05,
      size: { width: 640, height: 360 },
    };

    const { result } = copyToMp4(job);
    const mp4 = await result;
    expect(mp4.type).toBe("video/mp4");
    expect(mp4.size).toBeGreaterThan(200);

    const cancelled = copyToMp4(job);
    cancelled.cancel();
    await expect(cancelled.result).rejects.toThrow(/cancelled/i);
  });
});

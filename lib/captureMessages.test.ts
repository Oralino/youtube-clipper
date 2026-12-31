import { describe, expect, it } from "vitest";
import { captureAllows, captureCodec, captureFrameName } from "./captureMessages.ts";

describe("captureCodec", () => {
  it("reads back the format from the frame's name", () => {
    for (const codec of ["avc1", "av01", "vp9"] as const) {
      expect(captureCodec(captureFrameName(codec))).toBe(codec);
    }
  });

  it("ignores frames that aren't ours", () => {
    for (const name of ["", "avc1", "clip-ext-copy:", "clip-ext-copy:opus"]) {
      expect(captureCodec(name)).toBeNull();
    }
  });
});

describe("captureAllows", () => {
  it("allows only the chosen video format, and H.264 beside AV1", () => {
    const h264 = 'video/mp4; codecs="avc1.64002A"';
    const av1 = 'video/mp4; codecs="av01.0.13M.08"';
    const vp9 = 'video/webm; codecs="vp09.00.51.08.01.01.01.01.00"';
    expect([h264, av1, vp9].map((type) => captureAllows("avc1", type))).toEqual([
      true,
      false,
      false,
    ]);
    expect([h264, av1, vp9].map((type) => captureAllows("av01", type))).toEqual([
      true,
      true,
      false,
    ]);
    expect([h264, av1, vp9].map((type) => captureAllows("vp9", type))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("leaves out HDR", () => {
    expect(captureAllows("av01", 'video/mp4; codecs="av01.0.13M.10.0.110.09.16.09.0"')).toBe(false);
    expect(captureAllows("vp9", 'video/webm; codecs="vp9.2"')).toBe(false);
    expect(captureAllows("vp9", 'video/webm; codecs="vp9"')).toBe(true);
  });

  it("allows AAC sound and no other", () => {
    expect(captureAllows("vp9", 'audio/mp4; codecs="mp4a.40.2"')).toBe(true);
    for (const type of ['audio/webm; codecs="opus"', 'audio/mp4; codecs="ec-3"', "audio/webm"]) {
      expect(captureAllows("avc1", type)).toBe(false);
    }
  });

  it("checks every codec of a combined type", () => {
    expect(captureAllows("avc1", 'video/mp4; codecs="avc1.42001E, mp4a.40.2"')).toBe(true);
    expect(captureAllows("avc1", 'video/webm; codecs="vp9, opus"')).toBe(false);
  });
});

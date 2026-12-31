import { describe, expect, it } from "vitest";
import {
  codecOf,
  copyCodec,
  copySize,
  fpsOf,
  labelOf,
  linesOf,
  optionOf,
  upscaledSize,
  upscaleTargets,
} from "./quality.ts";

describe("quality labels", () => {
  it("reads lines and frame rate", () => {
    expect([linesOf("1080p60"), fpsOf("1080p60")]).toEqual([1080, 60]);
    expect([linesOf("2160p60 HDR"), fpsOf("2160p60 HDR")]).toEqual([2160, 60]);
    expect([linesOf("480p"), fpsOf("480p")]).toEqual([480, 30]);
    expect([linesOf("1080p Premium"), fpsOf("1080p Premium")]).toEqual([1080, 30]);
    expect([linesOf(null), fpsOf(null), linesOf("Auto")]).toEqual([null, undefined, null]);
  });
  it("finds a label and codec", () => {
    const info = {
      options: [
        { quality: "hd720", label: "720p", codec: "avc1" as const, size: null },
        { quality: "hd2160", label: "2160p", codec: null, size: null },
      ],
      current: "hd720",
    };
    expect(labelOf(info, "hd720")).toBe("720p");
    expect(labelOf(info, "tiny")).toBeNull();
    expect(labelOf(null, "hd720")).toBeNull();
    expect(codecOf(info, "hd720")).toBe("avc1");
    expect(codecOf(info, "hd2160")).toBeNull();
    expect(codecOf(info, "tiny")).toBeNull();
    expect(codecOf(null, "hd720")).toBeNull();
    expect(optionOf(info, "hd720")?.label).toBe("720p");
    expect(optionOf(info, null)).toBeNull();
  });
});

describe("copySize", () => {
  const formats = [
    { quality: "hd1080", mimeType: 'video/webm; codecs="vp9"', width: 1918, height: 1080 },
    { quality: "hd1080", mimeType: 'video/mp4; codecs="avc1.64002A"', width: 1920, height: 1080 },
    { quality: "hd1440", mimeType: 'video/webm; codecs="vp9"' },
  ];

  it("gives the size of the format that will be copied", () => {
    expect(copySize(formats, "hd1080", "avc1")).toEqual({ width: 1920, height: 1080 });
    expect(copySize(formats, "hd1080", "vp9")).toEqual({ width: 1918, height: 1080 });
  });

  it("is null when the format or its size is missing", () => {
    expect(copySize(formats, "hd1440", "vp9")).toBeNull();
    expect(copySize(formats, "hd2160", "vp9")).toBeNull();
    expect(copySize(formats, "hd1080", null)).toBeNull();
  });
});

describe("copyCodec", () => {
  it("recognises SDR avc1, av01 and vp9 formats", () => {
    expect(
      copyCodec([{ quality: "hd1080", mimeType: 'video/mp4; codecs="avc1.64002A"' }], "hd1080"),
    ).toBe("avc1");
    expect(
      copyCodec([{ quality: "hd2160", mimeType: 'video/mp4; codecs="av01.0.13M.08"' }], "hd2160"),
    ).toBe("av01");
    expect(copyCodec([{ quality: "hd1440", mimeType: 'video/webm; codecs="vp9"' }], "hd1440")).toBe(
      "vp9",
    );
    expect(
      copyCodec(
        [{ quality: "hd2160", mimeType: 'video/webm; codecs="vp09.00.51.08.01.01.01.01.00"' }],
        "hd2160",
      ),
    ).toBe("vp9");
  });

  it("picks the best codec in order avc1, vp9, av01", () => {
    const all = [
      { quality: "hd1080", mimeType: 'video/webm; codecs="vp9"' },
      { quality: "hd1080", mimeType: 'video/mp4; codecs="av01.0.13M.08"' },
      { quality: "hd1080", mimeType: 'video/mp4; codecs="avc1.64002A"' },
    ];
    expect(copyCodec(all, "hd1080")).toBe("avc1");

    const noAvc = [
      { quality: "hd2160", mimeType: 'video/webm; codecs="vp09.00.51.08.01.01.01.01.00"' },
      { quality: "hd2160", mimeType: 'video/mp4; codecs="av01.0.13M.08"' },
    ];
    expect(copyCodec(noAvc, "hd2160")).toBe("vp9");
  });

  it("ignores HDR formats", () => {
    expect(
      copyCodec(
        [
          { quality: "hd2160", mimeType: 'video/webm; codecs="vp9.2"' },
          { quality: "hd2160", mimeType: 'video/webm; codecs="vp09.02.51.10.01.09.16.09.00"' },
          {
            quality: "hd2160",
            mimeType: 'video/mp4; codecs="av01.0.13M.10.0.110.09.16.09.0"',
          },
          {
            quality: "hd2160",
            mimeType: 'video/mp4; codecs="av01.0.13M.12.0.110.09.16.09.0"',
          },
        ],
        "hd2160",
      ),
    ).toBeNull();

    // Falls back to an SDR stream when a higher-priority codec is HDR only.
    expect(
      copyCodec(
        [
          {
            quality: "hd2160",
            mimeType: 'video/mp4; codecs="av01.0.13M.10.0.110.09.16.09.0"',
          },
          { quality: "hd2160", mimeType: 'video/webm; codecs="vp09.00.51.08.01.01.01.01.00"' },
        ],
        "hd2160",
      ),
    ).toBe("vp9");
  });

  it("ignores audio, other qualities, unknown codecs and missing fields", () => {
    expect(
      copyCodec(
        [
          { quality: "hd1080", mimeType: 'audio/mp4; codecs="mp4a.40.2"' },
          { quality: "hd1080", mimeType: 'audio/webm; codecs="opus"' },
          { quality: "hd1080", mimeType: 'audio/mp4; codecs="avc1.64002A"' },
          { quality: "hd720", mimeType: 'video/mp4; codecs="avc1.64001F"' },
          { quality: "hd1080", mimeType: 'video/webm; codecs="vp8"' },
          { quality: "hd1080", mimeType: "video/mp4" },
          { quality: "hd1080" },
          { mimeType: 'video/mp4; codecs="avc1.64002A"' },
        ],
        "hd1080",
      ),
    ).toBeNull();
  });
});

describe("upscaling", () => {
  it("offers only larger sizes", () => {
    expect(upscaleTargets(1080)).toEqual([2160, 1440]);
    expect(upscaleTargets(2160)).toEqual([]);
    expect(upscaleTargets(null)).toEqual([]);
  });
  it("scales landscape, portrait and wide videos to even sizes", () => {
    expect(upscaledSize({ width: 1920, height: 1080 }, 1080, 2160)).toEqual({
      width: 3840,
      height: 2160,
    });
    expect(upscaledSize({ width: 720, height: 1280 }, 720, 1080)).toEqual({
      width: 1080,
      height: 1920,
    });
    expect(upscaledSize({ width: 854, height: 480 }, 480, 1080)).toEqual({
      width: 1922,
      height: 1080,
    });
    expect(upscaledSize({ width: 1920, height: 804 }, 1080, 1440)).toEqual({
      width: 2560,
      height: 1072,
    });
  });
});

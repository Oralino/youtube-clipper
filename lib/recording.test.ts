import { describe, expect, it } from "vitest";
import {
  clipFileName,
  defaultClipName,
  FrameRateMeter,
  intermediateBitrate,
  pickRecordingType,
  upscaledBitrate,
  videoBitrate,
  videoTitleFrom,
} from "./recording.ts";

describe("pickRecordingType", () => {
  it("prefers MP4 with H.264 and AAC", () => {
    expect(pickRecordingType(() => true)).toEqual({
      mimeType: "video/mp4;codecs=avc1,mp4a.40.2",
      extension: "mp4",
    });
  });

  it("falls back to WebM when MP4 isn't supported", () => {
    const webmOnly = (type: string) => type.startsWith("video/webm");
    expect(pickRecordingType(webmOnly)).toEqual({
      mimeType: "video/webm;codecs=vp9,opus",
      extension: "webm",
    });
  });

  it("returns null when nothing can be recorded", () => {
    expect(pickRecordingType(() => false)).toBeNull();
  });
});

describe("videoBitrate", () => {
  it("scales with resolution and frame rate", () => {
    expect(videoBitrate(1920, 1080, 30)).toBe(6_220_800);
    expect(videoBitrate(1920, 1080, 60)).toBe(12_441_600);
  });

  it("assumes 60 fps when the frame rate is unknown, so 60 fps videos aren't starved", () => {
    expect(videoBitrate(1920, 1080)).toBe(12_441_600);
    expect(videoBitrate(1920, 1080, NaN)).toBe(12_441_600);
    expect(videoBitrate(1920, 1080, 0)).toBe(12_441_600);
  });

  it("treats a measured rate above 60 as 60", () => {
    expect(videoBitrate(1920, 1080, 63.8)).toBe(12_441_600);
  });

  it("keeps small videos at a sensible minimum", () => {
    expect(videoBitrate(320, 240, 30)).toBe(2_500_000);
  });

  it("caps very large videos", () => {
    expect(videoBitrate(7680, 4320, 60)).toBe(40_000_000);
  });

  it("uses the minimum when the size is unknown", () => {
    expect(videoBitrate(0, 0, 30)).toBe(2_500_000);
    expect(videoBitrate(NaN, 1080, 30)).toBe(2_500_000);
  });
});

describe("upscaledBitrate", () => {
  const hd = { width: 1920, height: 1080 };
  it("is half the usual rate for the new size", () => {
    const uhd = { width: 3840, height: 2160 };
    expect(upscaledBitrate(hd, uhd, 30)).toBe(Math.round(videoBitrate(3840, 2160, 30) / 2));
  });

  it("is never less than for the size it's made from", () => {
    const slightlyLarger = { width: 2560, height: 1440 };
    expect(upscaledBitrate(hd, slightlyLarger, 60)).toBe(videoBitrate(1920, 1080, 60));
  });
});

describe("intermediateBitrate", () => {
  it("is twice the MP4's bitrate", () => {
    expect(intermediateBitrate(15_000_000, 60)).toBe(30_000_000);
  });

  it("leaves room for Auto quality to go up to 1080p60", () => {
    expect(intermediateBitrate(2_500_000, 60)).toBe(24_883_200);
  });

  it("limits a long recording to about 500 MB", () => {
    expect(intermediateBitrate(6_220_800, 400)).toBe(10_000_000);
  });

  it("never goes below the MP4's bitrate, however long the clip", () => {
    expect(intermediateBitrate(6_220_800, 3600)).toBe(6_220_800);
  });

  it("caps very large videos", () => {
    expect(intermediateBitrate(40_000_000, 10)).toBe(40_000_000);
  });
});

describe("FrameRateMeter", () => {
  /** Plays `seconds` at `fps`, sampled 4 times a second. */
  function play(meter: FrameRateMeter, fps: number, seconds: number, from = 0, frames = 0) {
    for (let i = 0; i <= seconds * 4; i++) meter.sample(from + i / 4, frames + (i * fps) / 4);
  }

  it("measures the frame rate of what plays", () => {
    const meter = new FrameRateMeter();
    play(meter, 60, 3);
    expect(meter.fps).toBeCloseTo(60);
  });

  it("doesn't answer before a second has played", () => {
    const meter = new FrameRateMeter();
    expect(meter.fps).toBeUndefined();
    play(meter, 60, 0.75);
    expect(meter.fps).toBeUndefined();
  });

  it("ignores seeks, forwards and backwards", () => {
    const meter = new FrameRateMeter();
    play(meter, 30, 2);
    play(meter, 30, 2, 100, 75);
    play(meter, 30, 2, 5, 150);
    expect(meter.fps).toBeCloseTo(30);
  });

  it("leaves out a small seek when told to skip it", () => {
    const meter = new FrameRateMeter();
    play(meter, 30, 2);
    meter.skip();
    play(meter, 30, 2, 2.5, 200);
    expect(meter.fps).toBeCloseTo(30);
  });

  it("starts over on reset", () => {
    const meter = new FrameRateMeter();
    play(meter, 30, 2);
    meter.reset();
    expect(meter.fps).toBeUndefined();
    play(meter, 60, 2);
    expect(meter.fps).toBeCloseTo(60);
  });
});

describe("videoTitleFrom", () => {
  it("drops YouTube's suffix and the unread count", () => {
    expect(videoTitleFrom("Me at the zoo - YouTube")).toBe("Me at the zoo");
    expect(videoTitleFrom("(3) Me at the zoo - YouTube")).toBe("Me at the zoo");
  });

  it("keeps a title without the suffix", () => {
    expect(videoTitleFrom("Me at the zoo")).toBe("Me at the zoo");
  });
});

describe("defaultClipName", () => {
  it("names the clip after the video and the range", () => {
    expect(defaultClipName("Me at the zoo", 5, 12)).toBe("Me at the zoo (0.05-0.12)");
    expect(defaultClipName("Long talk", 3723, 3800)).toBe("Long talk (1.02.03-1.03.20)");
  });

  it("removes characters that aren't allowed in file names", () => {
    expect(defaultClipName('A/B: "C" <D>?*|\\', 0, 5)).toBe("A B C D (0.00-0.05)");
  });

  it("shortens long titles, not the range, to fit 80 characters", () => {
    const name = defaultClipName("a".repeat(120), 0, 5);
    expect(name).toBe(`${"a".repeat(68)} (0.00-0.05)`);
    expect(name).toHaveLength(80);
  });

  it("drops trailing dots or spaces left by shortening", () => {
    expect(defaultClipName(`${"a".repeat(66)}. more`, 0, 5)).toBe(`${"a".repeat(66)} (0.00-0.05)`);
  });

  it("falls back to 'clip' when nothing usable is left", () => {
    expect(defaultClipName("  ???  ", 0, 5)).toBe("clip (0.00-0.05)");
  });
});

describe("clipFileName", () => {
  const fallback = "Me at the zoo (0.05-0.12)";

  it("uses the typed name", () => {
    expect(clipFileName("Elephants", fallback, "mp4")).toBe("Elephants.mp4");
  });

  it("uses the automatic name when nothing was typed", () => {
    expect(clipFileName("", fallback, "mp4")).toBe(`${fallback}.mp4`);
    expect(clipFileName("   ", fallback, "webm")).toBe(`${fallback}.webm`);
  });

  it("doesn't double a typed extension", () => {
    expect(clipFileName("Elephants.mp4", fallback, "mp4")).toBe("Elephants.mp4");
    expect(clipFileName("Elephants.MP4 ", fallback, "mp4")).toBe("Elephants.mp4");
    expect(clipFileName("Elephants.webm", fallback, "mp4")).toBe("Elephants.mp4");
  });

  it("cleans characters that aren't allowed and trailing dots", () => {
    expect(clipFileName('My: "best" clip?.', fallback, "mp4")).toBe("My best clip.mp4");
  });

  it("falls back when the typed name has nothing usable left", () => {
    expect(clipFileName("???", fallback, "mp4")).toBe(`${fallback}.mp4`);
  });

  it("keeps Windows reserved names usable", () => {
    expect(clipFileName("con", fallback, "mp4")).toBe("_con.mp4");
    expect(clipFileName("LPT1", fallback, "mp4")).toBe("_LPT1.mp4");
  });

  it("keeps the range of a long automatic name", () => {
    const longFallback = defaultClipName("b".repeat(150), 61, 75);
    expect(clipFileName("", longFallback, "mp4")).toBe(`${"b".repeat(68)} (1.01-1.15).mp4`);
  });

  it("caps very long names at 80 characters", () => {
    expect(clipFileName("x".repeat(200), fallback, "mp4")).toBe(`${"x".repeat(80)}.mp4`);
  });
});

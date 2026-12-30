import { describe, expect, it } from "vitest";
import { fpsOf, labelOf, linesOf, upscaledSize, upscaleTargets } from "./quality.ts";

describe("quality labels", () => {
  it("reads lines and frame rate", () => {
    expect([linesOf("1080p60"), fpsOf("1080p60")]).toEqual([1080, 60]);
    expect([linesOf("2160p60 HDR"), fpsOf("2160p60 HDR")]).toEqual([2160, 60]);
    expect([linesOf("480p"), fpsOf("480p")]).toEqual([480, 30]);
    expect([linesOf("1080p Premium"), fpsOf("1080p Premium")]).toEqual([1080, 30]);
    expect([linesOf(null), fpsOf(null), linesOf("Auto")]).toEqual([null, undefined, null]);
  });
  it("finds a label", () => {
    const info = { options: [{ quality: "hd720", label: "720p" }], current: "hd720" };
    expect(labelOf(info, "hd720")).toBe("720p");
    expect(labelOf(info, "tiny")).toBeNull();
    expect(labelOf(null, "hd720")).toBeNull();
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

import { describe, expect, it } from "vitest";
import { copyProgress, loadingPart } from "./saveProgress.ts";

describe("copyProgress", () => {
  const kinds = [
    { codec: "avc1", upscaled: false },
    { codec: "vp9", upscaled: false },
    { codec: "avc1", upscaled: true },
  ] as const;

  it("goes on from loading to encoding without a jump, and stops short of 100%", () => {
    for (const kind of kinds) {
      expect(copyProgress("loading", 0, kind)).toBe(0);
      expect(copyProgress("encoding", 0, kind)).toBe(copyProgress("loading", 1, kind));
      expect(copyProgress("encoding", 0.5, kind)).toBeGreaterThan(
        copyProgress("encoding", 0, kind),
      );
      expect(copyProgress("encoding", 1, kind)).toBe(0.99);
    }
  });

  it("stays within its stage", () => {
    expect(copyProgress("loading", 1.5, kinds[1])).toBe(0.5);
    expect(copyProgress("encoding", -1, kinds[1])).toBe(0.5);
  });
});

describe("loadingPart", () => {
  it("keeps moving while the player starts, and never passes the first data", () => {
    const waits = [0, 1, 3, 9, 30].map((seconds) => loadingPart(seconds, 0));
    expect(waits[0]).toBe(0);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(new Set(waits).size).toBe(waits.length);
    expect(waits.at(-1)).toBeLessThan(loadingPart(0, 0.01));
  });

  it("is done when everything is loaded", () => {
    expect(loadingPart(5, 1)).toBe(1);
  });
});

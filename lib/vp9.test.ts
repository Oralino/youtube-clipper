import { describe, expect, it } from "vitest";
import { withVp9ColourOf } from "./vp9.ts";

const hex = (text: string) => new Uint8Array(text.match(/../g)!.map((byte) => parseInt(byte, 16)));

// The first bytes of real 1440p keyframes: YouTube's (BT.709) and Firefox's encoder's (nothing).
const YOUTUBE = hex("82498342409ff059f0ff");
const FIREFOX = hex("82498342009ff059f234");

describe("withVp9ColourOf", () => {
  it("takes over the colours and nothing else", () => {
    expect(withVp9ColourOf(FIREFOX, YOUTUBE)).toEqual(hex("82498342409ff059f234"));
    expect(withVp9ColourOf(YOUTUBE, YOUTUBE)).toEqual(YOUTUBE);
    expect(FIREFOX[4]).toBe(0);
  });

  it("refuses another picture size", () => {
    const uhd = hex("8249834240eff086f0ff");
    expect(() => withVp9ColourOf(FIREFOX, uhd)).toThrow("another picture size");
  });

  it("refuses anything that isn't an 8-bit keyframe", () => {
    const delta = hex("86498342409ff059f0ff");
    const tenBit = hex("92498342409ff059f0ff");
    for (const frame of [delta, tenBit, YOUTUBE.subarray(0, 6), hex("82000000409ff05900ff")]) {
      expect(() => withVp9ColourOf(FIREFOX, frame)).toThrow("not a VP9 keyframe");
      expect(() => withVp9ColourOf(frame, YOUTUBE)).toThrow("not a VP9 keyframe");
    }
  });
});

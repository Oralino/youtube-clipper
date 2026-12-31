import { describe, expect, it } from "vitest";
import {
  avcCodecFor,
  avcCodecOf,
  joinNals,
  nalType,
  readAvcC,
  splitNals,
  withColour,
  withColourOf,
  writeAvcC,
} from "./h264.ts";

const hex = (text: string) => new Uint8Array(text.match(/../g)!.map((byte) => parseInt(byte, 16)));
const toHex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

// Real headers: YouTube's (with an unusual colour description) and Chrome's encoder's.
const YOUTUBE = hex(
  "01640028ffe1001e67640028acd100780227e5c05a82808320000003002000000781e306224001000468ebef2c",
);
const CHROME = hex(
  "01640c28ffe1001467640c28ac18d00f0044fcb3505010607844235001000468ce3c80fdf8f800",
);

// From Firefox's encoder, which leaves the colours out.
const FIREFOX_SPS = hex("67640028ac2cac0780227e5840000003004000000f036822114e");

describe("NAL units", () => {
  it("splits a sample and joins it again", () => {
    const sample = joinNals([hex("6764"), hex("68"), hex("65aabbcc")]);
    expect(toHex(sample)).toBe("0000000267640000000168" + "0000000465aabbcc");
    expect(splitNals(sample).map(nalType)).toEqual([7, 8, 5]);
  });

  it("refuses a sample that doesn't add up", () => {
    expect(() => splitNals(hex("0000000565aa"))).toThrow();
    expect(() => splitNals(hex("00000000"))).toThrow();
    expect(() => splitNals(hex("0000"))).toThrow();
  });
});

describe("avcC", () => {
  it("reads the headers and writes them back", () => {
    const sets = readAvcC(CHROME)!;
    expect(toHex(sets.pps)).toBe("68ce3c80");
    expect(toHex(writeAvcC(sets))).toBe(toHex(CHROME));
  });

  it("is null for anything but one of each with 4-byte lengths", () => {
    const twoSets = CHROME.slice();
    twoSets[5] = 0xe2;
    const shortLengths = CHROME.slice();
    shortLengths[4] = 0xfd;
    expect(readAvcC(twoSets)).toBeNull();
    expect(readAvcC(shortLengths)).toBeNull();
    for (let length = 0; length < CHROME.length - 4; length++) {
      expect(readAvcC(CHROME.subarray(0, length))).toBeNull();
    }
  });
});

describe("withColourOf", () => {
  const youtube = readAvcC(YOUTUBE)!.sps;
  const chrome = readAvcC(CHROME)!.sps;

  it("changes nothing when the colours are the same", () => {
    expect(toHex(withColourOf(youtube, youtube))).toBe(toHex(youtube));
    expect(toHex(withColourOf(chrome, chrome))).toBe(toHex(chrome));
  });

  it("takes over the other one's colours and nothing else", () => {
    const mixed = withColourOf(FIREFOX_SPS, youtube);
    expect(toHex(mixed)).not.toBe(toHex(FIREFOX_SPS));
    expect(toHex(withColourOf(mixed, FIREFOX_SPS))).toBe(toHex(FIREFOX_SPS));
    expect(toHex(withColourOf(youtube, mixed))).toBe(toHex(youtube));
  });

  it("refuses a cut-off header", () => {
    expect(() => withColourOf(chrome.subarray(0, 6), youtube)).toThrow();
  });
});

describe("withColour", () => {
  const chrome = readAvcC(CHROME)!.sps;
  const youtube = readAvcC(YOUTUBE)!.sps;
  const hd = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false } as const;

  it("writes what YouTube's own header has for the same colours", () => {
    const old = { ...hd, primaries: "bt470bg", matrix: "smpte170m" } as const;
    expect(toHex(withColour(youtube, old))).toBe(toHex(youtube));
    expect(toHex(withColour(FIREFOX_SPS, old))).toBe(toHex(withColourOf(FIREFOX_SPS, youtube)));
  });

  it("can be changed back", () => {
    const changed = withColour(chrome, { ...hd, fullRange: true });
    expect(toHex(changed)).not.toBe(toHex(withColour(chrome, hd)));
    expect(toHex(withColourOf(changed, chrome))).toBe(toHex(chrome));
  });

  it("leaves the header alone when the colours aren't known", () => {
    expect(withColour(youtube, undefined)).toBe(youtube);
    expect(withColour(youtube, { ...hd, matrix: undefined })).toBe(youtube);
  });
});

describe("avcCodecFor", () => {
  it("picks the lowest level that fits the size, speed and bitrate", () => {
    expect(avcCodecFor(1280, 720, 30, 5e6)).toBe("avc1.640028");
    expect(avcCodecFor(1920, 1080, 60, 12e6)).toBe("avc1.64002a");
    expect(avcCodecFor(1920, 1080, 30, 30e6)).toBe("avc1.64002a");
    expect(avcCodecFor(2560, 1440, 30, 10e6)).toBe("avc1.640032");
    expect(avcCodecFor(2560, 1440, 60, 10e6)).toBe("avc1.640033");
    expect(avcCodecFor(3840, 2160, 30, 20e6)).toBe("avc1.640033");
    expect(avcCodecFor(3840, 2160, 60, 20e6)).toBe("avc1.640034");
  });

  it("doesn't go up a level for a frame rate that's measured a little too high", () => {
    expect(avcCodecFor(3840, 2160, 30.4, 20e6)).toBe("avc1.640033");
  });
});

it("avcCodecOf names the header's profile and level", () => {
  expect(avcCodecOf(readAvcC(YOUTUBE)!.sps)).toBe("avc1.640028");
});

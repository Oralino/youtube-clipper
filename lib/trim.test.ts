import { describe, expect, it } from "vitest";
import { defaultRange, moveClip, trimWindow } from "./trim.ts";

describe("defaultRange", () => {
  it("takes the next 15 seconds", () => {
    expect(defaultRange(14.7, 600)).toEqual({ start: 14, end: 29 });
  });
  it("takes the last 15 seconds near the end", () => {
    expect(defaultRange(598, 600.4)).toEqual({ start: 585, end: 600 });
  });
  it("fits a very short video", () => {
    expect(defaultRange(3, 8.2)).toEqual({ start: 0, end: 8 });
  });
  it("looks back when the video has no known end", () => {
    expect(defaultRange(100, Infinity)).toEqual({ start: 85, end: 100 });
    expect(defaultRange(NaN, NaN)).toEqual({ start: 0, end: 1 });
  });
});

describe("trimWindow", () => {
  it("shows at least 30 seconds around the clip", () => {
    expect(trimWindow({ start: 100, end: 110 }, 600)).toEqual({ start: 90, end: 120 });
  });
  it("grows with long clips and stays inside the video", () => {
    expect(trimWindow({ start: 0, end: 100 }, 600)).toEqual({ start: 0, end: 250 });
    expect(trimWindow({ start: 590, end: 600 }, 600)).toEqual({ start: 570, end: 600 });
  });
  it("shows all of a short video", () => {
    expect(trimWindow({ start: 2, end: 8 }, 12)).toEqual({ start: 0, end: 12 });
  });
  it("works without a known duration", () => {
    expect(trimWindow({ start: 5, end: 20 }, NaN)).toEqual({ start: 0, end: 37.5 });
  });
});

describe("moveClip", () => {
  const limits = { start: 0, end: 60 };
  it("moves an edge by whole seconds and keeps 1 second", () => {
    expect(moveClip({ start: 10, end: 20 }, "start", 2.6, limits)).toEqual({ start: 13, end: 20 });
    expect(moveClip({ start: 10, end: 20 }, "start", 50, limits)).toEqual({ start: 19, end: 20 });
    expect(moveClip({ start: 10, end: 20 }, "end", -50, limits)).toEqual({ start: 10, end: 11 });
  });
  it("stops at the limits", () => {
    expect(moveClip({ start: 10, end: 20 }, "end", 99, { start: 0, end: 60.7 }).end).toBe(60);
  });
  it("moves the whole clip without changing its length", () => {
    expect(moveClip({ start: 10, end: 20 }, "both", 99, limits)).toEqual({ start: 50, end: 60 });
    expect(moveClip({ start: 10, end: 20 }, "both", -99, limits)).toEqual({ start: 0, end: 10 });
  });
});

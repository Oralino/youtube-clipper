import { describe, expect, it } from "vitest";
import { buildGroupBlob, groupStreamRuns, trimEnd } from "./streamPieces.ts";

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function mp4Box(type: string, ...children: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = concat(...children);
  const out = new Uint8Array(8 + body.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function makeTkhd(width: number, height: number, version: 0 | 1 = 0): Uint8Array<ArrayBuffer> {
  const bodyLen = version === 1 ? 96 : 84;
  const body = new Uint8Array(bodyLen);
  const view = new DataView(body.buffer);
  body[0] = version;
  view.setUint32(bodyLen - 8, Math.round(width * 65536));
  view.setUint32(bodyLen - 4, Math.round(height * 65536));
  return mp4Box("tkhd", body);
}

function makeMoov(width: number, height: number, version: 0 | 1 = 0): Uint8Array<ArrayBuffer> {
  return mp4Box("moov", mp4Box("trak", makeTkhd(width, height, version)));
}

function makeTfdt(time: bigint, version: 0 | 1): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(version === 1 ? 12 : 8);
  const view = new DataView(body.buffer);
  body[0] = version;
  if (version === 1) view.setBigUint64(4, time);
  else view.setUint32(4, Number(time));
  return mp4Box("tfdt", body);
}

function makeFragment(
  time: bigint,
  payloadBytes: number,
  tfdtVersion: 0 | 1 = 0,
  fill = 0xab,
): Uint8Array<ArrayBuffer> {
  const moof = mp4Box("moof", mp4Box("traf", makeTfdt(time, tfdtVersion)));
  const payload = new Uint8Array(payloadBytes).fill(fill);
  const mdat = mp4Box("mdat", payload);
  return concat(moof, mdat);
}

function ebmlIdBytes(id: number): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  let v = id;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return new Uint8Array(bytes);
}

function ebmlSizeVint(size: number): Uint8Array<ArrayBuffer> {
  if (size < 0x7f) return new Uint8Array([0x80 | size]);
  if (size < 0x3fff) return new Uint8Array([0x40 | (size >> 8), size & 0xff]);
  return new Uint8Array([0x20 | (size >> 16), (size >> 8) & 0xff, size & 0xff]);
}

function ebmlElem(id: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat(ebmlIdBytes(id), ebmlSizeVint(payload.byteLength), payload);
}

function ebmlUint(value: number): Uint8Array<ArrayBuffer> {
  if (value === 0) return new Uint8Array([0]);
  const bytes: number[] = [];
  let v = value;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return new Uint8Array(bytes);
}

function makeWebmInit(
  width: number,
  height: number,
  unknownSegment: boolean,
  extraClusters: Uint8Array = new Uint8Array(0),
): {
  ebml: Uint8Array<ArrayBuffer>;
  info: Uint8Array<ArrayBuffer>;
  tracks: Uint8Array<ArrayBuffer>;
  run: Uint8Array<ArrayBuffer>;
} {
  const ebml = ebmlElem(0x1a45dfa3, new Uint8Array([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
  const seekHead = ebmlElem(0x114d9b74, new Uint8Array([0xaa, 0xbb]));
  const voidElem = ebmlElem(0xec, new Uint8Array([0, 0, 0]));
  const info = ebmlElem(0x1549a966, ebmlElem(0x2ad7b1, ebmlUint(1_000_000)));
  const video = ebmlElem(
    0xe0,
    concat(ebmlElem(0xb0, ebmlUint(width)), ebmlElem(0xba, ebmlUint(height))),
  );
  const tracks = ebmlElem(0x1654ae6b, ebmlElem(0xae, video));
  const cues = ebmlElem(0x1c53bb6b, new Uint8Array([0x11, 0x22]));
  const body = concat(seekHead, voidElem, info, tracks, cues, extraClusters);
  const segHeader = unknownSegment
    ? new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    : concat(ebmlIdBytes(0x18538067), ebmlSizeVint(body.byteLength + 500));
  return { ebml, info, tracks, run: concat(ebml, segHeader, body) };
}

function makeWebmCluster(
  timecode: number,
  blockBytes: number,
  unknownSize = false,
  fill = 0x55,
): Uint8Array<ArrayBuffer> {
  const tc = ebmlElem(0xe7, ebmlUint(timecode));
  const block = ebmlElem(0xa3, new Uint8Array(blockBytes).fill(fill));
  const body = concat(tc, block);
  if (unknownSize) {
    return concat(
      new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      body,
    );
  }
  return ebmlElem(0x1f43b675, body);
}

function makeTrimMp4(options: {
  mvhdVersion: 0 | 1;
  timescale: number;
  tracks: {
    elstVersion: 0 | 1;
    entries: { duration: bigint; mediaTime: bigint }[];
  }[];
}): Uint8Array<ArrayBuffer> {
  const mvhdBody = new Uint8Array(options.mvhdVersion === 1 ? 112 : 100);
  const mvhdView = new DataView(mvhdBody.buffer);
  mvhdBody[0] = options.mvhdVersion;
  mvhdView.setUint32(options.mvhdVersion === 1 ? 20 : 12, options.timescale);
  const mvhd = mp4Box("mvhd", mvhdBody);

  const traks = options.tracks.map(({ elstVersion, entries }) => {
    const entrySize = elstVersion === 1 ? 20 : 12;
    const elstBody = new Uint8Array(8 + entries.length * entrySize);
    const elstView = new DataView(elstBody.buffer);
    elstBody[0] = elstVersion;
    elstView.setUint32(4, entries.length);
    entries.forEach((entry, index) => {
      const off = 8 + index * entrySize;
      if (elstVersion === 1) {
        elstView.setBigUint64(off, entry.duration);
        elstView.setBigInt64(off + 8, entry.mediaTime);
        elstView.setInt16(off + 16, 1);
      } else {
        elstView.setUint32(off, Number(entry.duration));
        elstView.setInt32(off + 4, Number(entry.mediaTime));
        elstView.setInt16(off + 8, 1);
      }
    });
    return mp4Box("trak", mp4Box("edts", mp4Box("elst", elstBody)));
  });

  return concat(mp4Box("ftyp", new Uint8Array(8)), mp4Box("moov", mvhd, ...traks));
}

describe("groupStreamRuns (MP4)", () => {
  it("handles tfdt v0 and v1, unsorted arrival, repeats keeping longest, continuation runs, and mid-mdat cuts", async () => {
    const ftyp = mp4Box("ftyp", new Uint8Array([1, 2, 3, 4]));
    const sidx = mp4Box("sidx", new Uint8Array(12));
    const moov = makeMoov(1920, 1080, 0);

    const frag200Short = makeFragment(200n, 4, 0, 0x11);
    const frag200Long = makeFragment(200n, 20, 0, 0x22);
    const frag100 = makeFragment(100n, 10, 0, 0x33);
    const bigTfdt = (1n << 33n) + 42n;
    const fragBig = makeFragment(bigTfdt, 14, 1, 0x44);
    const fragCutMidMdat = makeFragment(300n, 40, 0, 0x55);
    const truncated = fragCutMidMdat.subarray(0, fragCutMidMdat.byteLength - 10);

    // Run 1: init + ignored box + out-of-order frag200 (short) + cut fragment at the end.
    const run1 = concat(ftyp, moov, sidx, frag200Short, truncated);
    // Run 2 (after seek/abort): no new init, repeats frag200 (longer), arrives unsorted (big before 100).
    const run2 = concat(fragBig, frag100, frag200Long);

    const groups = groupStreamRuns([
      { type: 'video/mp4; codecs="avc1.64002A"', runs: [run1, run2] },
    ]);
    expect(groups).toHaveLength(1);
    const group = groups[0]!;
    expect(group.container).toBe("mp4");
    expect(group.kind).toBe("video");
    expect(group.size).toEqual({ width: 1920, height: 1080 });
    expect([...group.pieces.keys()].sort((a, b) => (a < b ? -1 : 1))).toEqual([
      100n,
      200n,
      bigTfdt,
    ]);
    // Keeps longest for tfdt 200 and drops truncated tfdt 300.
    expect(group.pieces.get(200n)![0]!.byteLength).toBe(frag200Long.byteLength);
    expect(group.pieces.has(300n)).toBe(false);
    // Subarray view shares the underlying ArrayBuffer without copying.
    expect(group.pieces.get(100n)![0]!.buffer).toBe(run2.buffer);

    const rebuilt = new Uint8Array(await buildGroupBlob(group).arrayBuffer());
    expect(rebuilt).toEqual(concat(ftyp, moov, frag100, frag200Long, fragBig));
  });

  it("separates two inits of different sizes including tkhd v1", () => {
    const ftyp = mp4Box("ftyp", new Uint8Array(4));
    const moov1080 = makeMoov(1920, 1080, 0);
    const moov720 = makeMoov(1280, 720, 1);
    const f1 = makeFragment(0n, 8, 0);
    const f2 = makeFragment(1000n, 8, 0);

    const groups = groupStreamRuns([
      {
        type: 'video/mp4; codecs="av01.0.08M.08"',
        runs: [concat(ftyp, moov1080, f1), concat(ftyp, moov720, f2)],
      },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.size)).toEqual([
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 },
    ]);
    expect(groups[0]!.pieces.size).toBe(1);
    expect(groups[1]!.pieces.size).toBe(1);
  });
});

describe("groupStreamRuns (WebM)", () => {
  it("handles known and unknown Segment sizes, unknown-size Clusters, SeekHead/Cues stripping, seeks, repeats, unsorted arrival, and mid-cluster cuts", async () => {
    const c2000Short = makeWebmCluster(2000, 4, false, 0x11);
    const c2000Long = makeWebmCluster(2000, 24, false, 0x22);
    const c0Unknown = makeWebmCluster(0, 12, true, 0x33);
    const c1000Unknown = makeWebmCluster(1000, 16, true, 0x44);
    const c3000Full = makeWebmCluster(3000, 30, false, 0x55);
    const c3000Cut = c3000Full.subarray(0, c3000Full.byteLength - 8);
    const c4000UnknownFull = makeWebmCluster(4000, 20, true, 0x66);
    const c4000UnknownCut = c4000UnknownFull.subarray(0, c4000UnknownFull.byteLength - 5);

    // Known Segment size (larger than run), includes SeekHead/Void/Cues, short 2000 cluster, cut 3000 cluster.
    const init = makeWebmInit(1920, 1080, false, concat(c2000Short, c3000Cut));
    // Run 2 after seek: no new init; unknown-size clusters arriving unsorted + longer 2000 cluster + cut unknown-size cluster.
    const run2 = concat(c1000Unknown, c0Unknown, c2000Long, c4000UnknownCut);

    const groups = groupStreamRuns([{ type: 'video/webm; codecs="vp9"', runs: [init.run, run2] }]);
    expect(groups).toHaveLength(1);
    const group = groups[0]!;
    expect(group.container).toBe("webm");
    expect(group.size).toEqual({ width: 1920, height: 1080 });
    expect([...group.pieces.keys()].sort((a, b) => (a < b ? -1 : 1))).toEqual([0n, 1000n, 2000n]);
    expect(group.pieces.get(2000n)![0]!.byteLength).toBe(c2000Long.byteLength);
    expect(group.pieces.has(3000n)).toBe(false);
    expect(group.pieces.has(4000n)).toBe(false);

    const unknownSeg = new Uint8Array([
      0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ]);
    const rebuilt = new Uint8Array(await buildGroupBlob(group).arrayBuffer());
    expect(rebuilt).toEqual(
      concat(init.ebml, unknownSeg, init.info, init.tracks, c0Unknown, c1000Unknown, c2000Long),
    );
  });

  it("handles unknown Segment size and separates two WebM inits of different sizes", () => {
    const a = makeWebmInit(1280, 720, true, makeWebmCluster(0, 8));
    const b = makeWebmInit(2560, 1440, true, makeWebmCluster(0, 8));
    const groups = groupStreamRuns([{ type: 'video/webm; codecs="vp9"', runs: [a.run, b.run] }]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.size)).toEqual([
      { width: 1280, height: 720 },
      { width: 2560, height: 1440 },
    ]);
  });
});

describe("trimEnd", () => {
  it("trims mvhd v0 + elst v0 tracks in place and leaves shorter tracks untouched", () => {
    const mp4 = makeTrimMp4({
      mvhdVersion: 0,
      timescale: 1000,
      tracks: [
        {
          elstVersion: 0,
          entries: [
            { duration: 500n, mediaTime: -1n },
            { duration: 10_000n, mediaTime: 0n },
          ],
        },
        {
          elstVersion: 0,
          entries: [{ duration: 4000n, mediaTime: 0n }],
        },
      ],
    });

    const trimmed = trimEnd(mp4, 5.0);
    expect(trimmed).toBe(1);

    // Inspect the two elst boxes directly.
    const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
    // Find first elst (2 entries) -> second entry duration should be 5000 - 500 = 4500.
    const elstOffsets: number[] = [];
    for (let i = 0; i + 4 <= mp4.byteLength; i++) {
      if (mp4[i] === 0x65 && mp4[i + 1] === 0x6c && mp4[i + 2] === 0x73 && mp4[i + 3] === 0x74) {
        elstOffsets.push(i - 4);
      }
    }
    expect(elstOffsets).toHaveLength(2);
    expect(dv.getUint32(elstOffsets[0]! + 16)).toBe(500);
    expect(dv.getUint32(elstOffsets[0]! + 28)).toBe(4500);
    expect(dv.getUint32(elstOffsets[1]! + 16)).toBe(4000);
  });

  it("trims mvhd v1 + elst v1 tracks with 64-bit durations and works on subarray views", () => {
    const raw = makeTrimMp4({
      mvhdVersion: 1,
      timescale: 1_000_000,
      tracks: [
        {
          elstVersion: 1,
          entries: [{ duration: 6_000_000_000n, mediaTime: 0n }],
        },
        {
          elstVersion: 1,
          entries: [
            { duration: 1_000_000_000n, mediaTime: -1n },
            { duration: 5_000_000_000n, mediaTime: 100n },
          ],
        },
      ],
    });
    // Wrap inside a larger buffer at a non-zero byteOffset to test DataView offset handling.
    const padded = new Uint8Array(raw.byteLength + 16);
    padded.set(raw, 8);
    const viewSlice = padded.subarray(8, 8 + raw.byteLength);

    const trimmed = trimEnd(viewSlice, 5000); // 5_000_000_000 ticks (> uint32 max)
    expect(trimmed).toBe(2);

    const dv = new DataView(viewSlice.buffer, viewSlice.byteOffset, viewSlice.byteLength);
    const elstOffsets: number[] = [];
    for (let i = 0; i + 4 <= viewSlice.byteLength; i++) {
      if (
        viewSlice[i] === 0x65 &&
        viewSlice[i + 1] === 0x6c &&
        viewSlice[i + 2] === 0x73 &&
        viewSlice[i + 3] === 0x74
      ) {
        elstOffsets.push(i - 4);
      }
    }
    expect(elstOffsets).toHaveLength(2);
    expect(dv.getBigUint64(elstOffsets[0]! + 16)).toBe(5_000_000_000n);
    expect(dv.getBigUint64(elstOffsets[1]! + 16)).toBe(1_000_000_000n);
    expect(dv.getBigUint64(elstOffsets[1]! + 36)).toBe(4_000_000_000n);
  });
});

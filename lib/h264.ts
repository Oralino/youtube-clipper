// The parts of H.264 needed to put two differently encoded pieces in one MP4, for media/cleanStart.ts.

type Bytes = Uint8Array<ArrayBuffer>;

export const NAL_SLICE = 1;
export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;

export const nalType = (nal: Uint8Array) => nal[0]! & 31;

/** Splits an MP4 sample into its NAL units (each has a 4-byte length in front). Throws when that doesn't add up. */
export function splitNals(sample: Uint8Array): Uint8Array[] {
  const view = new DataView(sample.buffer, sample.byteOffset, sample.byteLength);
  const nals: Uint8Array[] = [];
  let at = 0;
  while (at < sample.length) {
    if (at + 4 > sample.length) throw new Error("cut-off NAL length");
    const length = view.getUint32(at);
    if (length === 0 || at + 4 + length > sample.length) throw new Error("bad NAL length");
    nals.push(sample.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return nals;
}

/** The reverse of splitNals. */
export function joinNals(nals: readonly Uint8Array[]): Bytes {
  const sample = new Uint8Array(nals.reduce((sum, nal) => sum + 4 + nal.length, 0));
  const view = new DataView(sample.buffer);
  let at = 0;
  for (const nal of nals) {
    view.setUint32(at, nal.length);
    sample.set(nal, at + 4);
    at += 4 + nal.length;
  }
  return sample;
}

export interface ParameterSets {
  sps: Uint8Array;
  pps: Uint8Array;
}

/** Reads the one SPS and PPS of an avcC box; null when there are more, or samples have other length fields. */
export function readAvcC(avcC: Uint8Array): ParameterSets | null {
  if (avcC[0] !== 1 || (avcC[4]! & 3) !== 3) return null;
  const read = (at: number, count: number) => {
    if (count !== 1 || at + 2 > avcC.length) return null;
    const end = at + 2 + ((avcC[at]! << 8) | avcC[at + 1]!);
    return end > at + 2 && end <= avcC.length ? { nal: avcC.subarray(at + 2, end), end } : null;
  };
  const sps = read(6, avcC[5]! & 31);
  const pps = sps && read(sps.end + 1, avcC[sps.end] ?? 0);
  return sps && pps ? { sps: sps.nal, pps: pps.nal } : null;
}

export function writeAvcC({ sps, pps }: ParameterSets): Bytes {
  const head = [1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1, sps.length >> 8, sps.length & 255];
  // High profile and up also say 4:2:0 and 8 bits.
  const tail = sps[1]! >= 100 ? [0xfd, 0xf8, 0xf8, 0] : [];
  return new Uint8Array([...head, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps, ...tail]);
}

/** The bits of a NAL unit after its first byte, without the bytes that only keep it from looking like a start code. */
function toBits(nal: Uint8Array): string {
  let bits = "";
  let zeros = 0;
  for (const byte of nal.subarray(1)) {
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    bits += byte.toString(2).padStart(8, "0");
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return bits;
}

function fromBits(first: number, bits: string): Bytes {
  const bytes = [first];
  let zeros = 0;
  for (let at = 0; at < bits.length; at += 8) {
    const byte = parseInt(bits.slice(at, at + 8).padEnd(8, "0"), 2);
    if (zeros >= 2 && byte <= 3) {
      bytes.push(3);
      zeros = 0;
    }
    bytes.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return new Uint8Array(bytes);
}

/** Splits an SPS around its colour description (`video_signal_type`), all as bits without the end marker. */
function aroundColour(sps: Uint8Array): { before: string; colour: string; after: string } {
  const bits = toBits(sps);
  const end = bits.lastIndexOf("1");
  let at = 0;
  const u = (count: number) => {
    if (at + count > end) throw new Error("cut-off SPS");
    const value = parseInt(bits.slice(at, at + count), 2);
    at += count;
    return value;
  };
  const ue = () => {
    let zeros = 0;
    while (u(1) === 0) zeros++;
    return zeros === 0 ? 0 : 2 ** zeros - 1 + u(zeros);
  };
  const profile = u(8);
  u(16);
  ue();
  if (profile >= 100) {
    if (ue() !== 1) throw new Error("not 4:2:0");
    ue();
    ue();
    u(1);
    if (u(1)) throw new Error("SPS with scaling lists");
  }
  ue();
  const orderType = ue();
  if (orderType === 0) ue();
  else if (orderType === 1) throw new Error("SPS with picture order type 1");
  ue();
  u(1);
  ue();
  ue();
  if (!u(1)) throw new Error("interlaced video");
  u(1);
  if (u(1)) for (let side = 0; side < 4; side++) ue();
  const vui = at;
  // Without this block at all: one with nothing in it but the colours.
  if (!u(1)) return { before: `${bits.slice(0, vui)}100`, colour: "0", after: "000000" };
  if (u(1) && u(8) === 255) u(32);
  if (u(1)) u(1);
  const start = at;
  if (u(1)) {
    u(4);
    if (u(1)) u(24);
  }
  return {
    before: bits.slice(0, start),
    colour: bits.slice(start, at),
    after: bits.slice(at, end),
  };
}

/**
 * Gives `sps` the colour description of `source`. Players use one for the whole file, so with two of them
 * the picture would change colour where the pieces meet.
 */
export function withColourOf(sps: Uint8Array, source: Uint8Array): Bytes {
  const { before, after } = aroundColour(sps);
  return fromBits(sps[0]!, `${before}${aroundColour(source).colour}${after}1`);
}

// The numbers H.264 has for WebCodecs' names.
const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFERS: Record<string, number> = { bt709: 1, smpte170m: 6, "iec61966-2-1": 13 };
const MATRICES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };

/** Gives `sps` this colour description, for upscaleClip. Without a known one it stays as it is. */
export function withColour(sps: Uint8Array, colour: VideoColorSpaceInit | undefined): Uint8Array {
  const numbers = [
    PRIMARIES[colour?.primaries ?? ""],
    TRANSFERS[colour?.transfer ?? ""],
    MATRICES[colour?.matrix ?? ""],
  ];
  if (numbers.includes(undefined)) return sps;
  const { before, after } = aroundColour(sps);
  const bits = numbers.map((number) => number!.toString(2).padStart(8, "0")).join("");
  // "Unspecified" kind of video (5), its range, and that the three numbers follow.
  return fromBits(sps[0]!, `${before}1101${colour?.fullRange ? 1 : 0}1${bits}${after}1`);
}

// Level × 10, and the most it allows in High profile: 16x16 blocks per picture and per second, and bits/s.
const LEVELS = [
  [40, 8192, 245_760, 25_000_000],
  [42, 8704, 522_240, 62_500_000],
  [50, 22_080, 589_824, 168_750_000],
  [51, 36_864, 983_040, 300_000_000],
  [52, 36_864, 2_073_600, 300_000_000],
] as const;

/** The name of High profile at the lowest level (from 4) that fits, for a VideoEncoderConfig. */
export function avcCodecFor(width: number, height: number, fps: number, bitrate: number): string {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  // A frame rate measured over a short clip can come out a little too high.
  const perSecond = blocks * fps * 0.98;
  const level =
    LEVELS.find(
      ([, size, speed, bits]) => blocks <= size && perSecond <= speed && bitrate <= bits,
    )?.[0] ?? 52;
  return `avc1.6400${level.toString(16)}`;
}

/** The codec name that belongs to `sps`. */
export function avcCodecOf(sps: Uint8Array): string {
  return `avc1.${[...sps.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

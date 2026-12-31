/** Video dimensions parsed from a container init segment. */
export interface StreamSize {
  width: number;
  height: number;
}

/** One track's runs already read into memory, for `groupStreamRuns`. */
export interface RawCapturedTrack {
  type: string;
  runs: Uint8Array<ArrayBuffer>[];
}

/** A rebuilt stream group sharing one init segment, produced by `groupStreamRuns` for `media/copyToMp4.ts`. */
export interface StreamGroup {
  container: "mp4" | "webm";
  kind: "video" | "audio";
  /** Decoded from `tkhd` (MP4) or `TrackEntry > Video` (WebM), or null for audio / missing metadata. */
  size: StreamSize | null;
  /** Subarray slices forming the init segment (no extra copies). */
  init: Uint8Array<ArrayBuffer>[];
  /** Media pieces keyed by `tfdt` (MP4) or Cluster `Timecode` (WebM); value is one or two subarray slices. */
  pieces: Map<bigint, Uint8Array<ArrayBuffer>[]>;
}

interface Mp4Box {
  type: string;
  start: number;
  dataStart: number;
  end: number;
}

interface EbmlHeader {
  id: number;
  dataStart: number;
  size: number | null;
}

const WEBM_EBML = 0x1a45dfa3;
const WEBM_SEGMENT = 0x18538067;
const WEBM_SEEK_HEAD = 0x114d9b74;
const WEBM_INFO = 0x1549a966;
const WEBM_TRACKS = 0x1654ae6b;
const WEBM_CUES = 0x1c53bb6b;
const WEBM_CLUSTER = 0x1f43b675;
const WEBM_TIMECODE = 0xe7;
const WEBM_TRACK_ENTRY = 0xae;
const WEBM_VIDEO = 0xe0;
const WEBM_PIXEL_WIDTH = 0xb0;
const WEBM_PIXEL_HEIGHT = 0xba;

// Segment header rewritten with an 8-byte unknown size so concatenated Clusters stay valid regardless
// of the original Segment size written by the player or encoder.
const UNKNOWN_SEGMENT_HEADER = new Uint8Array([
  0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);

// Segment-level and top-level element IDs that terminate an unknown-size Cluster.
const WEBM_BOUNDARY_IDS = new Set([
  WEBM_EBML,
  WEBM_SEGMENT,
  WEBM_SEEK_HEAD,
  WEBM_INFO,
  WEBM_TRACKS,
  WEBM_CUES,
  WEBM_CLUSTER,
  0x1043a770, // Chapters
  0x1941a469, // Attachments
  0x1254c367, // Tags
]);

function u32(data: Uint8Array, offset: number): number {
  return (
    ((data[offset]! << 24) |
      (data[offset + 1]! << 16) |
      (data[offset + 2]! << 8) |
      data[offset + 3]!) >>>
    0
  );
}

function boxTag(data: Uint8Array, offset: number): string {
  return String.fromCharCode(
    data[offset + 4]!,
    data[offset + 5]!,
    data[offset + 6]!,
    data[offset + 7]!,
  );
}

/**
 * Reads one MP4 box header at `offset` within `[offset, limit)`. Handles 32-bit and 64-bit extended
 * sizes and returns null if the box is malformed or truncated past `limit`.
 */
function readMp4Box(data: Uint8Array, offset: number, limit: number): Mp4Box | null {
  if (offset + 8 > limit) return null;
  const size32 = u32(data, offset);
  const type = boxTag(data, offset);
  if (size32 === 1) {
    if (offset + 16 > limit) return null;
    const high = u32(data, offset + 8);
    const low = u32(data, offset + 12);
    const size = high * 2 ** 32 + low;
    if (!Number.isSafeInteger(size) || size < 16 || offset + size > limit) return null;
    return { type, start: offset, dataStart: offset + 16, end: offset + size };
  }
  if (size32 < 8 || offset + size32 > limit) return null;
  return { type, start: offset, dataStart: offset + 8, end: offset + size32 };
}

/**
 * Finds the first MP4 box matching a nested path of four-character box types within `[start, end)`.
 * Used by MP4 init/fragment parsers and `trimEnd`.
 */
function findMp4Box(
  data: Uint8Array,
  path: readonly string[],
  start = 0,
  end = data.length,
): Mp4Box | null {
  for (let offset = start; offset + 8 <= end;) {
    const box = readMp4Box(data, offset, end);
    if (!box) return null;
    if (box.type === path[0]) {
      return path.length === 1 ? box : findMp4Box(data, path.slice(1), box.dataStart, box.end);
    }
    offset = box.end;
  }
  return null;
}

/**
 * Extracts display dimensions from `moov > trak > tkhd` (16.16 fixed-point in the last 8 bytes of
 * `tkhd`). Called when creating an MP4 video group so `copyToMp4` can match `job.size`.
 */
function mp4Size(moov: Uint8Array): StreamSize | null {
  const root = readMp4Box(moov, 0, moov.length);
  if (!root) return null;
  for (let offset = root.dataStart; offset + 8 <= root.end;) {
    const box = readMp4Box(moov, offset, root.end);
    if (!box) break;
    if (box.type === "trak") {
      const tkhd = findMp4Box(moov, ["tkhd"], box.dataStart, box.end);
      if (tkhd) {
        const version = moov[tkhd.dataStart];
        const minSize = version === 1 ? 104 : 92;
        if (tkhd.end - tkhd.start >= minSize) {
          const width = u32(moov, tkhd.end - 8) / 65536;
          const height = u32(moov, tkhd.end - 4) / 65536;
          if (width > 0 && height > 0) return { width, height };
        }
      }
    }
    offset = box.end;
  }
  return null;
}

/**
 * Reads `baseMediaDecodeTime` from `moof > traf > tfdt` (version 0 uint32 or version 1 uint64).
 * Used to key MP4 fragments for deduplication and ordering.
 */
function mp4Tfdt(moof: Uint8Array): bigint | null {
  const tfdt = findMp4Box(moof, ["moof", "traf", "tfdt"]);
  if (!tfdt || tfdt.dataStart + 4 > tfdt.end) return null;
  const version = moof[tfdt.dataStart];
  if (version === 1) {
    if (tfdt.dataStart + 12 > tfdt.end) return null;
    return (BigInt(u32(moof, tfdt.dataStart + 4)) << 32n) | BigInt(u32(moof, tfdt.dataStart + 8));
  }
  if (version === 0) {
    if (tfdt.dataStart + 8 > tfdt.end) return null;
    return BigInt(u32(moof, tfdt.dataStart + 4));
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sliceListEqual(a: readonly Uint8Array[], b: readonly Uint8Array[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!bytesEqual(a[i]!, b[i]!)) return false;
  }
  return true;
}

function totalBytes(slices: readonly Uint8Array[]): number {
  let sum = 0;
  for (const slice of slices) sum += slice.byteLength;
  return sum;
}

/**
 * Reads an EBML element ID (1-4 bytes, marker bit kept) and VINT data size (1-8 bytes, marker bit
 * masked; all-1s data bits return `size: null` for unknown size). Returns null on malformed or cut data.
 */
function readEbmlHeader(data: Uint8Array, offset: number, limit: number): EbmlHeader | null {
  if (offset >= limit) return null;
  const idFirst = data[offset]!;
  let idLen = 1;
  while (idLen <= 4 && (idFirst & (0x80 >> (idLen - 1))) === 0) idLen++;
  if (idLen > 4 || offset + idLen > limit) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + data[offset + i]!;

  const sizeOffset = offset + idLen;
  if (sizeOffset >= limit) return null;
  const sizeFirst = data[sizeOffset]!;
  let sizeLen = 1;
  while (sizeLen <= 8 && (sizeFirst & (0x80 >> (sizeLen - 1))) === 0) sizeLen++;
  if (sizeLen > 8 || sizeOffset + sizeLen > limit) return null;

  let raw = BigInt(sizeFirst & (0xff >>> sizeLen));
  for (let i = 1; i < sizeLen; i++) raw = (raw << 8n) | BigInt(data[sizeOffset + i]!);
  const unknownSentinel = (1n << BigInt(7 * sizeLen)) - 1n;
  const dataStart = sizeOffset + sizeLen;
  if (raw === unknownSentinel) return { id, dataStart, size: null };
  const size = Number(raw);
  if (!Number.isSafeInteger(size)) return null;
  return { id, dataStart, size };
}

function readEbmlUint(data: Uint8Array, start: number, end: number): bigint | null {
  const len = end - start;
  if (len < 0 || len > 8 || end > data.length) return null;
  let value = 0n;
  for (let i = start; i < end; i++) value = (value << 8n) | BigInt(data[i]!);
  return value;
}

/**
 * Extracts `PixelWidth` (0xB0) and `PixelHeight` (0xBA) from `Tracks > TrackEntry (0xAE) > Video (0xE0)`.
 * Called when creating a WebM video group so `copyToMp4` can match `job.size`.
 */
function webmSize(tracks: Uint8Array): StreamSize | null {
  const root = readEbmlHeader(tracks, 0, tracks.length);
  if (!root || root.size === null) return null;
  const tracksEnd = Math.min(tracks.length, root.dataStart + root.size);

  for (let pos = root.dataStart; pos < tracksEnd;) {
    const entry = readEbmlHeader(tracks, pos, tracksEnd);
    if (!entry || entry.size === null || entry.dataStart + entry.size > tracksEnd) break;
    const entryEnd = entry.dataStart + entry.size;
    if (entry.id === WEBM_TRACK_ENTRY) {
      for (let ep = entry.dataStart; ep < entryEnd;) {
        const child = readEbmlHeader(tracks, ep, entryEnd);
        if (!child || child.size === null || child.dataStart + child.size > entryEnd) break;
        const childEnd = child.dataStart + child.size;
        if (child.id === WEBM_VIDEO) {
          let width = 0;
          let height = 0;
          for (let vp = child.dataStart; vp < childEnd;) {
            const prop = readEbmlHeader(tracks, vp, childEnd);
            if (!prop || prop.size === null || prop.dataStart + prop.size > childEnd) break;
            const propEnd = prop.dataStart + prop.size;
            if (prop.id === WEBM_PIXEL_WIDTH) {
              const v = readEbmlUint(tracks, prop.dataStart, propEnd);
              if (v !== null) width = Number(v);
            } else if (prop.id === WEBM_PIXEL_HEIGHT) {
              const v = readEbmlUint(tracks, prop.dataStart, propEnd);
              if (v !== null) height = Number(v);
            }
            vp = propEnd;
          }
          if (width > 0 && height > 0) return { width, height };
        }
        ep = childEnd;
      }
    }
    pos = entryEnd;
  }
  return null;
}

/**
 * Finds the end of an unknown-size WebM Cluster by walking its child elements until the next
 * Cluster/top-level element ID or `limit`. Returns null if a child element is truncated.
 */
function findUnknownClusterEnd(data: Uint8Array, dataStart: number, limit: number): number | null {
  let pos = dataStart;
  while (pos < limit) {
    // Peek just the element ID first so a boundary element with a huge/unknown size stops cleanly.
    const first = data[pos]!;
    let idLen = 1;
    while (idLen <= 4 && (first & (0x80 >> (idLen - 1))) === 0) idLen++;
    if (idLen > 4 || pos + idLen > limit) return null;
    let id = 0;
    for (let i = 0; i < idLen; i++) id = id * 256 + data[pos + i]!;
    if (WEBM_BOUNDARY_IDS.has(id)) return pos;

    const child = readEbmlHeader(data, pos, limit);
    if (!child || child.size === null || child.dataStart + child.size > limit) return null;
    pos = child.dataStart + child.size;
  }
  return pos;
}

/**
 * Reads the Cluster's `Timecode` (0xE7) child element as a bigint. Used to key WebM Clusters for
 * deduplication and sorting.
 */
function webmClusterTimecode(data: Uint8Array, dataStart: number, end: number): bigint | null {
  for (let pos = dataStart; pos < end;) {
    const child = readEbmlHeader(data, pos, end);
    if (!child || child.size === null || child.dataStart + child.size > end) break;
    const childEnd = child.dataStart + child.size;
    if (child.id === WEBM_TIMECODE) return readEbmlUint(data, child.dataStart, childEnd);
    pos = childEnd;
  }
  return null;
}

interface InternalGroup {
  group: StreamGroup;
  keySlices: Uint8Array[];
}

function getOrCreateGroup(
  groups: InternalGroup[],
  keySlices: Uint8Array[],
  create: () => StreamGroup,
): StreamGroup {
  for (const entry of groups) {
    if (sliceListEqual(entry.keySlices, keySlices)) return entry.group;
  }
  const group = create();
  groups.push({ group, keySlices });
  return group;
}

function putLongestPiece(group: StreamGroup, key: bigint, piece: Uint8Array<ArrayBuffer>[]): void {
  const existing = group.pieces.get(key);
  if (!existing || totalBytes(piece) > totalBytes(existing)) {
    group.pieces.set(key, piece);
  }
}

/**
 * Splits MP4 runs into init segments (`ftyp` + `moov`) and `moof` + `mdat` pieces keyed by `tfdt`.
 * Called by `groupStreamRuns`; keeps subarray views and drops any box truncated by a buffer abort.
 */
function parseMp4Track(
  runs: readonly Uint8Array<ArrayBuffer>[],
  kind: "video" | "audio",
  groups: InternalGroup[],
): void {
  let currentGroup: StreamGroup | null = null;
  let lastFtyp: Uint8Array<ArrayBuffer> | null = null;

  for (const run of runs) {
    let ftyp = lastFtyp;
    let moof: Uint8Array<ArrayBuffer> | null = null;
    let moofStart = -1;

    for (let offset = 0; offset + 8 <= run.length;) {
      const box = readMp4Box(run, offset, run.length);
      if (!box) break;
      const slice = run.subarray(box.start, box.end);
      offset = box.end;

      if (box.type === "ftyp") {
        ftyp = slice;
        lastFtyp = slice;
      } else if (box.type === "moov") {
        const init = ftyp ? [ftyp, slice] : [slice];
        currentGroup = getOrCreateGroup(groups, [slice], () => ({
          container: "mp4",
          kind,
          size: kind === "video" ? mp4Size(slice) : null,
          init,
          pieces: new Map(),
        }));
        moof = null;
      } else if (box.type === "moof") {
        moof = slice;
        moofStart = box.start;
      } else if (box.type === "mdat" && moof && currentGroup) {
        const key = mp4Tfdt(moof);
        if (key !== null) {
          // Keep a single contiguous subarray when mdat immediately follows moof; otherwise two views.
          const contiguous = moofStart + moof.byteLength === box.start;
          const piece = contiguous ? [run.subarray(moofStart, box.end)] : [moof, slice];
          putLongestPiece(currentGroup, key, piece);
        }
        moof = null;
      }
    }
  }
}

/**
 * Splits WebM runs into normalized init segments (`EBML` + unknown-size `Segment` + `Info` + `Tracks`,
 * without `SeekHead`/`Cues`) and `Cluster` pieces keyed by `Timecode`. Called by `groupStreamRuns`.
 */
function parseWebmTrack(
  runs: readonly Uint8Array<ArrayBuffer>[],
  kind: "video" | "audio",
  groups: InternalGroup[],
): void {
  let currentGroup: StreamGroup | null = null;

  for (const run of runs) {
    let pendingEbml: Uint8Array<ArrayBuffer> | null = null;
    let pendingInfo: Uint8Array<ArrayBuffer> | null = null;
    let pendingTracks: Uint8Array<ArrayBuffer> | null = null;

    const tryCommitInit = () => {
      if (!pendingEbml || !pendingInfo || !pendingTracks) return;
      const ebml = pendingEbml;
      const info = pendingInfo;
      const tracks = pendingTracks;
      currentGroup = getOrCreateGroup(groups, [ebml, info, tracks], () => ({
        container: "webm",
        kind,
        size: kind === "video" ? webmSize(tracks) : null,
        init: [ebml, UNKNOWN_SEGMENT_HEADER, info, tracks],
        pieces: new Map(),
      }));
      pendingEbml = null;
      pendingInfo = null;
      pendingTracks = null;
    };

    for (let pos = 0; pos < run.length;) {
      const header = readEbmlHeader(run, pos, run.length);
      if (!header) break;

      if (header.id === WEBM_SEGMENT) {
        // Enter the Segment container whether its size is known (often the full video length) or unknown.
        pos = header.dataStart;
        continue;
      }

      if (header.id === WEBM_CLUSTER) {
        const end =
          header.size === null
            ? findUnknownClusterEnd(run, header.dataStart, run.length)
            : header.dataStart + header.size <= run.length
              ? header.dataStart + header.size
              : null;
        if (end === null) break;
        if (currentGroup) {
          const timecode = webmClusterTimecode(run, header.dataStart, end);
          if (timecode !== null) {
            putLongestPiece(currentGroup, timecode, [run.subarray(pos, end)]);
          }
        }
        pos = end;
        continue;
      }

      if (header.size === null || header.dataStart + header.size > run.length) break;
      const end = header.dataStart + header.size;
      const slice = run.subarray(pos, end);
      pos = end;

      if (header.id === WEBM_EBML) {
        pendingEbml = slice;
        pendingInfo = null;
        pendingTracks = null;
      } else if (header.id === WEBM_INFO && pendingEbml) {
        pendingInfo = slice;
        tryCommitInit();
      } else if (header.id === WEBM_TRACKS && pendingEbml) {
        pendingTracks = slice;
        tryCommitInit();
      }
      // SeekHead, Cues, Void, and any other top-level elements are intentionally skipped.
    }
  }
}

/**
 * Groups captured MP4 and WebM track runs by init segment, deduplicating repeated pieces (keeping
 * the longest per timestamp key) and dropping incomplete trailing boxes/clusters. Called by
 * `media/copyToMp4.ts` before opening each candidate group with Mediabunny.
 */
export function groupStreamRuns(tracks: readonly RawCapturedTrack[]): StreamGroup[] {
  const mp4Video: InternalGroup[] = [];
  const mp4Audio: InternalGroup[] = [];
  const webmVideo: InternalGroup[] = [];
  const webmAudio: InternalGroup[] = [];

  for (const track of tracks) {
    const mime = track.type.trim().toLowerCase();
    const kind = mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : null;
    if (!kind) continue;

    const isWebm = mime.includes("webm");
    const isMp4 = mime.includes("mp4");
    if (isWebm) {
      parseWebmTrack(track.runs, kind, kind === "video" ? webmVideo : webmAudio);
    } else if (isMp4) {
      parseMp4Track(track.runs, kind, kind === "video" ? mp4Video : mp4Audio);
    }
  }

  return [...mp4Video, ...webmVideo, ...mp4Audio, ...webmAudio].map((entry) => entry.group);
}

/**
 * Rebuilds one stream group as a Blob from its init segment and pieces sorted by key. Uses the
 * existing subarray views directly so large 4K clips are never copied into one giant buffer.
 */
export function buildGroupBlob(group: StreamGroup): Blob {
  const sorted = [...group.pieces.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const parts: Uint8Array<ArrayBuffer>[] = [...group.init];
  for (const [, slices] of sorted) {
    for (const slice of slices) parts.push(slice);
  }
  const type =
    group.container === "webm"
      ? group.kind === "audio"
        ? "audio/webm"
        : "video/webm"
      : group.kind === "audio"
        ? "audio/mp4"
        : "video/mp4";
  return new Blob(parts, { type });
}

/**
 * Trims the last edit-list (`elst`) entry of every track in an MP4 so playback ends at `seconds`,
 * hiding extra reference frames that B-frames forced past the clip end. Handles `mvhd` v0/v1 and
 * `elst` v0/v1 in place, returning the number of tracks modified. Called by `media/copyToMp4.ts`.
 */
export function trimEnd(mp4: Uint8Array, seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  const moov = findMp4Box(mp4, ["moov"]);
  if (!moov) return 0;
  const mvhd = findMp4Box(mp4, ["mvhd"], moov.dataStart, moov.end);
  if (!mvhd || mvhd.dataStart + 4 > mvhd.end) return 0;

  const mvhdVersion = mp4[mvhd.dataStart];
  if (mvhdVersion !== 0 && mvhdVersion !== 1) return 0;
  const timescaleOffset = mvhd.dataStart + (mvhdVersion === 1 ? 20 : 12);
  if (timescaleOffset + 4 > mvhd.end) return 0;
  const timescale = u32(mp4, timescaleOffset);
  if (timescale === 0) return 0;

  const want = BigInt(Math.round(seconds * timescale));
  const view = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  let trimmed = 0;

  for (let offset = moov.dataStart; offset + 8 <= moov.end;) {
    const box = readMp4Box(mp4, offset, moov.end);
    if (!box) break;
    offset = box.end;
    if (box.type !== "trak") continue;

    const elst = findMp4Box(mp4, ["edts", "elst"], box.dataStart, box.end);
    if (!elst || elst.dataStart + 8 > elst.end) continue;
    const elstVersion = mp4[elst.dataStart];
    if (elstVersion !== 0 && elstVersion !== 1) continue;

    const entryCount = u32(mp4, elst.dataStart + 4);
    const entrySize = elstVersion === 1 ? 20 : 12;
    if (elst.dataStart + 8 + entryCount * entrySize > elst.end) continue;

    let used = 0n;
    for (let k = 0; k < entryCount; k++) {
      const entryOffset = elst.dataStart + 8 + k * entrySize;
      const dur =
        elstVersion === 1 ? view.getBigUint64(entryOffset) : BigInt(view.getUint32(entryOffset));
      if (k === entryCount - 1 && used + dur > want && want >= used) {
        const nextDur = want - used;
        if (elstVersion === 1) view.setBigUint64(entryOffset, nextDur);
        else view.setUint32(entryOffset, Number(nextDur));
        trimmed++;
      }
      used += dur;
    }
  }

  return trimmed;
}

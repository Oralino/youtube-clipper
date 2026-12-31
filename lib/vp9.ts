// The part of VP9 needed to put two differently encoded pieces in one file, for media/cleanStart.ts.

/**
 * Gives an encoded keyframe the colour description of `source`, a keyframe of the video it's joined to:
 * Firefox's encoder leaves it out, and players then guess. Both are 8-bit (profile 0), where these are the
 * first 4 bits after the start: 8 bits of flags and 3 fixed bytes. The picture's size follows, which has to be
 * the same. Throws when it isn't, or when one of them is no such keyframe.
 */
export function withVp9ColourOf(keyframe: Uint8Array, source: Uint8Array): Uint8Array {
  for (const frame of [keyframe, source]) {
    // The first two bits are always 10, then 0 0 for profile 0, 0 for a real frame, and 0 for a keyframe.
    const isKeyframe = frame.length > 9 && frame[0]! >> 2 === 0b100000;
    if (!isKeyframe || frame[1] !== 0x49 || frame[2] !== 0x83 || frame[3] !== 0x42) {
      throw new Error("not a VP9 keyframe");
    }
  }
  const sizeOf = (frame: Uint8Array) => [
    frame[4]! & 15,
    frame[5],
    frame[6],
    frame[7],
    frame[8]! >> 4,
  ];
  if (sizeOf(keyframe).join() !== sizeOf(source).join()) throw new Error("another picture size");
  const result = keyframe.slice();
  result[4] = (source[4]! & 0xf0) | (keyframe[4]! & 15);
  return result;
}

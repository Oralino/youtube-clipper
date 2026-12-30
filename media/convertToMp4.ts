import {
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  WEBM,
} from "mediabunny";
import { AUDIO_BPS } from "../lib/recording.ts";

export interface Mp4Conversion {
  /** Resolves with the MP4, or rejects if the conversion failed or was cancelled. */
  result: Promise<Blob>;
  cancel: () => void;
}

/** How to encode the MP4. Without `size`, the video keeps the size of the recording's first frame. */
export interface Mp4Video {
  bitrate: number;
  size?: { width: number; height: number };
}

/**
 * Converts a recorded WebM to MP4 with the browser's own encoders: H.264 video at the recording's
 * size (scaled only if the quality changed while recording), and AAC audio where the browser can
 * encode it, otherwise the recording's Opus copied as-is (Firefox has no AAC encoder). Used for
 * Firefox (whose MediaRecorder can't write MP4) and for Chrome when its MP4 recording fails.
 * `preferSoftware` avoids a hardware H.264 encoder that fails.
 */
export function convertToMp4(
  webm: Blob,
  { bitrate, size }: Mp4Video,
  onProgress: (progress: number) => void,
  { preferSoftware = false }: { preferSoftware?: boolean } = {},
): Mp4Conversion {
  let conversion: Conversion | null = null;
  let cancelled = false;

  const result = (async () => {
    // YouTube audio is 48 kHz stereo.
    const aac = await canEncodeAudio("aac", {
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: AUDIO_BPS,
    });
    const target = new BufferTarget();
    const input = new Input({ source: new BlobSource(webm), formats: [WEBM] });
    try {
      conversion = await Conversion.init({
        input,
        output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }),
        // `fit` keeps one output size: if YouTube's "Auto" quality changes resolution mid-clip, all
        // frames are fitted into it instead of breaking the encoder. That is the first frame's size
        // unless `size` is given; the recorder gives the largest one played, so a clip that starts in
        // low quality isn't shrunk to it. It also rounds odd sizes to even for H.264.
        video: {
          codec: "avc",
          bitrate,
          ...size,
          fit: "contain",
          hardwareAcceleration: preferSoftware ? "prefer-software" : "no-preference",
        },
        audio: aac ? { codec: "aac", bitrate: AUDIO_BPS } : { codec: "opus" },
      });
      if (cancelled) throw new Error("cancelled");
      if (!conversion.isValid) {
        const reasons = conversion.discardedTracks.map((track) => track.reason).join(", ");
        throw new Error(`can't convert this recording (${reasons})`);
      }
      conversion.onProgress = onProgress;
      await conversion.execute();
      if (!target.buffer) throw new Error("the conversion produced no file");
      return new Blob([target.buffer], { type: "video/mp4" });
    } finally {
      input.dispose();
    }
  })();

  return {
    result,
    cancel: () => {
      cancelled = true;
      void conversion?.cancel();
    },
  };
}

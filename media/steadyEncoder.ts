import { CustomVideoEncoder, EncodedPacket, type VideoCodec, type VideoSample } from "mediabunny";

const RESTART_S = 2;
const MAX_QUEUED = 8;
const QUEUE_CHECK_MS = 2;

/**
 * H.264 encoder for convertToMp4 in Firefox, registered there with Mediabunny. Firefox's encoder only
 * keeps to the bitrate on average over the whole file: a busy second takes as much as it likes, and what
 * follows gets next to nothing and turns into blocks (owner's report, 2026-12-30: 22 Mbps, then 0.2). It
 * ignores `bitrateMode` and quantizers, so this starts a new encoder every 2 seconds, each with a fresh
 * budget. Each one starts with a key frame and has the same settings, so they join into one video.
 */
export class SteadyEncoder extends CustomVideoEncoder {
  private encoder: VideoEncoder | null = null;
  private startedAt = 0;
  private error: Error | null = null;

  /** Anything else is left to Mediabunny's own encoding, with its checks and error messages. */
  static override supports(codec: VideoCodec, config: VideoEncoderConfig): boolean {
    const evenSize = config.width % 2 === 0 && config.height % 2 === 0;
    const byBitrate = config.bitrate !== undefined && config.bitrateMode !== "quantizer";
    return codec === "avc" && evenSize && byBitrate && typeof VideoEncoder !== "undefined";
  }

  init() {}

  async encode(sample: VideoSample, options: VideoEncoderEncodeOptions) {
    if (this.error) throw this.error;
    const restart = !this.encoder || sample.timestamp - this.startedAt >= RESTART_S;
    if (restart) {
      await this.finish();
      this.start(sample.timestamp);
    }
    const frame = sample.toVideoFrame();
    try {
      this.encoder?.encode(frame, { ...options, keyFrame: restart || options.keyFrame });
    } finally {
      frame.close();
    }
    // Frames are large; don't let them pile up in memory.
    while (this.encoder && this.encoder.encodeQueueSize > MAX_QUEUED && !this.error) {
      await new Promise((resolve) => setTimeout(resolve, QUEUE_CHECK_MS));
    }
    if (this.error) throw this.error;
  }

  async flush() {
    await this.finish();
    if (this.error) throw this.error;
  }

  close() {
    if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
    this.encoder = null;
  }

  private start(timestamp: number) {
    this.startedAt = timestamp;
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => this.onPacket(EncodedPacket.fromEncodedChunk(chunk), meta),
      error: (error) => {
        this.error = error;
        this.onError(error);
      },
    });
    this.encoder.configure(this.config);
  }

  /** Gets the last frames out of the current encoder before the next one starts. */
  private async finish() {
    try {
      if (this.encoder?.state === "configured") await this.encoder.flush();
    } finally {
      this.close();
    }
  }
}

import {
  CAPTURE_REPLY,
  CAPTURE_REQUEST,
  captureAllows,
  captureCodec,
  type CaptureReply,
} from "../lib/captureMessages.ts";
import type { CopyCodec } from "../lib/streamCapture.ts";

interface Buffer {
  type: string;
  runs: Blob[][];
}

/**
 * Keeps a copy of the video data YouTube's player loads, for media/copyStream.ts, which makes a clip of it
 * without encoding again. It does nothing except in the frame made for a save. It runs in the page's world and
 * before YouTube's own scripts, because the player reaches for these browser functions as it starts.
 */
export default defineContentScript({
  matches: ["*://www.youtube.com/*"],
  world: "MAIN",
  runAt: "document_start",
  allFrames: true,
  main() {
    const codec = window.top === window ? null : captureCodec(window.name);
    if (codec) capture(codec);
  },
});

function capture(codec: CopyCodec) {
  allowOnly(codec);

  const sources = new WeakMap<object, Buffer[]>();
  const buffers = new WeakMap<SourceBuffer, Buffer>();
  // YouTube attaches a source by URL, so that's how the playing one is found again.
  const urls = new Map<string, object>();

  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    const url = createObjectURL(object);
    if (!(object instanceof Blob)) urls.set(url, object);
    return url;
  };

  for (const Source of mediaSources()) {
    const addSourceBuffer = Source.prototype.addSourceBuffer;
    Source.prototype.addSourceBuffer = function (type) {
      const added = addSourceBuffer.call(this, type);
      const buffer: Buffer = { type, runs: [[]] };
      buffers.set(added, buffer);
      sources.set(this, [...(sources.get(this) ?? []), buffer]);
      return added;
    };
  }

  const { appendBuffer, abort, changeType } = SourceBuffer.prototype;
  SourceBuffer.prototype.appendBuffer = function (data) {
    // A Blob copies the bytes, which the player may reuse, and lets the browser keep them out of memory.
    // Shifted times would no longer match the video's, so such data isn't used at all.
    const buffer = buffers.get(this);
    if (this.timestampOffset !== 0) buffers.delete(this);
    if (buffer && this.timestampOffset !== 0) buffer.runs = [];
    else buffer?.runs.at(-1)?.push(new Blob([data]));
    return appendBuffer.call(this, data);
  };
  SourceBuffer.prototype.abort = function () {
    buffers.get(this)?.runs.push([]);
    return abort.call(this);
  };
  SourceBuffer.prototype.changeType = function (type) {
    // Another container would need reading in another way; leaving it out makes the save record instead.
    const buffer = buffers.get(this);
    if (buffer) buffer.runs = [];
    buffers.delete(this);
    return changeType.call(this, type);
  };

  window.addEventListener(CAPTURE_REQUEST, () => {
    // Only the source that plays now: another one held an ad or another quality.
    const video = document.querySelector<HTMLVideoElement>("#movie_player video");
    // An ad's data could be as long and as large as the clip.
    const inAd = document.querySelector("#movie_player")?.classList.contains("ad-showing");
    const source = !inAd && video && (urls.get(video.currentSrc || video.src) ?? video.srcObject);
    const playing = source ? sources.get(source) : undefined;
    const reply: CaptureReply = {
      type: CAPTURE_REPLY,
      tracks:
        playing?.map(({ type, runs }) => ({
          type,
          runs: runs.filter((run) => run.length > 0).map((run) => new Blob(run)),
        })) ?? null,
    };
    window.parent.postMessage(reply, location.origin);
  });
}

/** Safari's variant exists in other browsers too now and then; YouTube takes it when it's there. */
function mediaSources(): (typeof MediaSource)[] {
  const managed = (window as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
  return managed ? [MediaSource, managed] : [MediaSource];
}

/** Makes the browser claim to play only `codec` and AAC, so that is what YouTube sends. */
function allowOnly(codec: CopyCodec) {
  for (const Source of mediaSources()) {
    const isTypeSupported = Source.isTypeSupported.bind(Source);
    Source.isTypeSupported = (type) => captureAllows(codec, type) && isTypeSupported(type);
    // In a worker the player's data would go unseen.
    Object.defineProperty(Source, "canConstructInDedicatedWorker", { value: false });
  }
  const canPlayType = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (type) {
    return captureAllows(codec, type) ? canPlayType.call(this, type) : "";
  };
  const capabilities = navigator.mediaCapabilities;
  const decodingInfo = capabilities?.decodingInfo.bind(capabilities);
  if (!decodingInfo) return;
  capabilities.decodingInfo = async (configuration) => {
    const info = await decodingInfo(configuration);
    const types = [configuration.video?.contentType, configuration.audio?.contentType];
    const allowed = types.every((type) => !type || captureAllows(codec, type));
    // This player only has to load the clip, not play it well, so a slow computer still gets 4K.
    const supported = allowed && info.supported;
    return { ...info, supported, smooth: supported, powerEfficient: supported };
  };
}

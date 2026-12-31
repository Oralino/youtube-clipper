import { useEffect, useRef, useState, type RefObject } from "react";
import {
  AUDIO_BPS,
  clipFileName,
  defaultClipName,
  FrameRateMeter,
  intermediateBitrate,
  pickRecordingType,
  upscaledBitrate,
  videoBitrate,
  videoTitleFrom,
} from "../lib/recording.ts";
import { optionOf, fpsOf, labelOf, linesOf, upscaledSize } from "../lib/quality.ts";
import { copyProgress, type CopyStage, loadingPart } from "../lib/saveProgress.ts";
import type { CopyJob } from "../lib/streamCapture.ts";
import { getVideoPage } from "../lib/videoId.ts";
import { adShowing } from "../media/ad.ts";
import { convertInBackground } from "../media/convertInBackground.ts";
import type { CopyConversion } from "../media/conversionMessages.ts";
import { convertToMp4, type Mp4Conversion, type Mp4Video } from "../media/convertToMp4.ts";
import { copyInBackground } from "../media/copyInBackground.ts";
import { copyStream } from "../media/copyStream.ts";
import { copyToMp4 } from "../media/copyToMp4.ts";
import { holdQuality, readQuality, releaseQuality } from "../media/playerQuality.ts";
import { seekPaused } from "../media/seek.ts";

/** `webm`: the MP4 conversion failed, so the recording was saved as WebM instead. */
export type SaveFailure =
  | "unsupported"
  | "protected"
  | "ad"
  | "paused"
  | "skipped"
  | "quality"
  | "quality-changed"
  | "failed"
  | "webm";

/** The video a save records. */
export interface SaveSource {
  video: HTMLVideoElement;
  /** The panel's own player (PreviewPane), silent and apart from what the user is watching. */
  own: boolean;
}

export interface SaveRequest {
  /** Where the player for an exact copy goes, so an ad in it can be seen; without one it stays hidden. */
  copySlot: RefObject<HTMLElement | null>;
  /** Finds the player to record, which may still have to load. */
  getSource: (isStopped: () => boolean) => Promise<SaveSource>;
  start: number;
  end: number;
  /** Empty for the automatic name. */
  name: string;
  /** The YouTube quality to save, or null for the one playing. */
  quality: string | null;
  /** Lines to upscale to (1440 for 1440p), or null. */
  upscale: number | null;
}

export type SaveStatus =
  | { state: "idle" }
  /** Waiting for the player to have the quality that will be saved. */
  | { state: "preparing" }
  /**
   * `copying`: YouTube's own data is being copied, faster than playing; otherwise the clip is recorded.
   * `ad`: the copy waits for an ad YouTube shows first. `progress`: how far
   * the whole save is, from 0 to 1; for a copy that goes on into `converting`.
   */
  | {
      state: "saving";
      elapsed: number;
      total: number;
      copying: boolean;
      ad: boolean;
      progress: number;
    }
  | { state: "converting"; progress: number }
  | { state: "saved" }
  | { state: "failed"; reason: SaveFailure };

/** Moments worth announcing to screen readers; the caller words them. */
export type SaveEvent =
  | { type: "started"; total: number; copying: boolean }
  | { type: "progress"; elapsed: number; total: number }
  | { type: "ad" }
  | { type: "converting" }
  | { type: "saved" }
  | { type: "stopped" }
  | { type: "failed"; reason: SaveFailure };

// Firefox names it mozCaptureStream; neither is in TypeScript's DOM types for media elements.
type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

// Firefox's content scripts can't encode video, so Firefox converts in the background page. Chrome's
// background is a service worker that can't receive the recording, so Chrome converts here.
const convert: typeof convertInBackground = import.meta.env.FIREFOX
  ? convertInBackground
  : convertToMp4;

// Mediabunny is only in Firefox's background page, so a copied stream is put together there too.
const joinStream: typeof copyInBackground = import.meta.env.FIREFOX ? copyInBackground : copyToMp4;

// A fresh player often gets what the last one didn't.
const COPY_TRIES = 2;
// How often the progress moves on while the copying player starts.
const START_CHECK_MS = 250;
const SAVED_MS = 2000;
// Long clips get a progress announcement this often; shorter ones only at the start and end.
const ANNOUNCE_EVERY_S = 30;
// Seeks that move the playhead less than this are YouTube's own (buffering, quality switches).
const SKIP_THRESHOLD_S = 1;
// An MP4 recording that hasn't delivered any data by now (Chrome writes a header within about a
// second) has a broken H.264 encoder; the save restarts in WebM.
const MP4_DATA_TIMEOUT_MS = 2500;
// When YouTube reloads the video, how long it takes to say whether that was for an ad.
const RELOAD_REASON_MS = 300;
// Keeps the file's temporary URL alive long enough for the browser to start the download.
const REVOKE_MS = 60_000;

/**
 * Saves start→end of the video to a file. It first tries to copy YouTube's own data (`copy`), which loses
 * nothing and takes seconds; if that can't be done it plays the clip in real time and records it, in the
 * player `getSource` gives: normally the panel's own, so the page's video can be watched, paused or
 * skipped meanwhile. Unmounting (closing the panel, changing video) discards a recording in progress.
 * `mainVideo` is the page's video, whose frame rate is measured for the bitrate.
 */
export default function useClipRecorder(
  mainVideo: HTMLVideoElement,
  onEvent: (event: SaveEvent) => void,
) {
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });
  // Ends the recording in progress with the given outcome.
  const finish = useRef<((outcome: Outcome) => void) | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The MP4 conversion after recording (Firefox), or the joining of a copied stream, so Stop saving and closing can cancel it.
  const conversion = useRef<Mp4Conversion | null>(null);
  // Set while a failed MP4 recording is shutting down before its WebM retry. `finish` is already
  // cleared then, so Stop saving and closing cancel the retry through this instead.
  const pendingRetry = useRef<{ cancelled: boolean } | null>(null);
  // Set while a stream is copied or the player switches quality, before the recording exists.
  const preparing = useRef<Attempt | null>(null);
  const frameRate = useRef(new FrameRateMeter());
  const emit = useRef(onEvent);
  useEffect(() => {
    emit.current = onEvent;
  });

  useEffect(
    () => () => {
      finish.current?.({ kind: "discard", pause: false });
      cancelPreparing();
      cancelRetry();
      cancelConversion();
      clearTimeout(savedTimer.current);
    },
    [],
  );

  // Runs from the moment the panel opens, so the frame rate is usually known before a save starts.
  useEffect(() => {
    const video = mainVideo;
    const meter = frameRate.current;
    const sample = () => {
      if (video.seeking) return;
      // Ads play in the same video element, often at another frame rate than the video.
      if (adShowing(video)) return meter.skip();
      meter.sample(video.currentTime, video.getVideoPlaybackQuality().totalVideoFrames);
    };
    const skip = () => meter.skip();
    const reset = () => meter.reset();
    reset();
    video.addEventListener("timeupdate", sample);
    video.addEventListener("seeking", skip);
    video.addEventListener("resize", reset);
    return () => {
      video.removeEventListener("timeupdate", sample);
      video.removeEventListener("seeking", skip);
      video.removeEventListener("resize", reset);
    };
  }, [mainVideo]);

  function fail(reason: SaveFailure) {
    releaseQuality();
    setStatus({ state: "failed", reason });
    emit.current({ type: "failed", reason });
  }

  function saved(file: Blob, name: string) {
    downloadFile(file, name);
    setStatus({ state: "saved" });
    emit.current({ type: "saved" });
    savedTimer.current = setTimeout(() => setStatus({ state: "idle" }), SAVED_MS);
  }

  function cancelPreparing(): boolean {
    if (!preparing.current) return false;
    preparing.current.cancelled = true;
    preparing.current.copying.abort();
    preparing.current = null;
    releaseQuality();
    return true;
  }

  function cancelRetry(): boolean {
    const retry = pendingRetry.current;
    if (!retry) return false;
    pendingRetry.current = null;
    retry.cancelled = true;
    releaseQuality();
    return true;
  }

  function cancelConversion(): boolean {
    const job = conversion.current;
    if (!job) return false;
    conversion.current = null;
    job.cancel();
    return true;
  }

  /** Turns a WebM recording into an MP4; if that fails, the WebM is saved so the clip isn't lost. */
  function convertAndSave(
    webm: Blob,
    mp4Video: Mp4Video,
    name: (extension: "mp4" | "webm") => string,
  ) {
    let shown = -1;
    setStatus({ state: "converting", progress: 0 });
    emit.current({ type: "converting" });
    const job = convert(webm, mp4Video, (progress) => {
      // Re-render per whole percent, not on every progress callback.
      const percent = Math.floor(progress * 100);
      if (percent > shown) {
        shown = percent;
        setStatus({ state: "converting", progress });
      }
    });
    conversion.current = job;
    job.result
      .then((mp4) => {
        if (conversion.current !== job) return;
        conversion.current = null;
        saved(mp4, name("mp4"));
      })
      .catch((error: unknown) => {
        // Cancelled by Stop saving or closing the panel: nothing to report.
        if (conversion.current !== job) return;
        conversion.current = null;
        logError("converting to MP4", error);
        downloadFile(webm, name("webm"));
        fail("webm");
      });
  }

  /**
   * Saves the clip as an exact copy of what YouTube sends: copyStream gets the data and copyToMp4 puts it
   * in an MP4, upscaled if asked for. Returns false when that isn't possible, so `save` records the clip
   * instead; true when it's saved, or was stopped.
   */
  async function copy(request: SaveRequest, attempt: Attempt): Promise<boolean> {
    const { start, end } = request;
    const info = readQuality(mainVideo);
    const quality = request.quality ?? info?.current;
    const { codec, size, label } = optionOf(info, quality ?? null) ?? {};
    const videoId = getVideoPage(location.href)?.id;
    // A live stream has no fixed times to copy between.
    if (!Number.isFinite(mainVideo.duration)) return false;
    if (!quality || !codec || !size || !videoId) return false;

    const lines = linesOf(label ?? null) ?? Math.min(size.width, size.height);
    const upscale =
      request.upscale !== null && request.upscale > lines
        ? upscaledSize(size, lines, request.upscale)
        : undefined;

    const total = end - start;
    let shown = -1;
    // The bar never goes back, for example after an ad; only a new try starts over.
    let reached = 0;
    /** Re-renders per whole percent, unless something else changed too. */
    const show = (stage: CopyStage, part: number, ad = false, changed = false) => {
      const now = copyProgress(stage, part, { codec, upscaled: upscale !== undefined });
      const progress = Math.max(now, reached);
      reached = progress;
      const percent = Math.floor(progress * 100);
      if (attempt.cancelled || (percent === shown && !changed)) return;
      shown = percent;
      if (stage === "encoding" && upscale) return setStatus({ state: "converting", progress });
      setStatus({ state: "saving", elapsed: progress * total, total, copying: true, ad, progress });
    };
    show("loading", 0, false, true);
    emit.current({ type: "started", total, copying: true });
    let starting = true;
    // Kept in `conversion`, so Stop saving and closing the panel cancel it.
    const settle = (joining: CopyConversion) => {
      if (conversion.current === joining) conversion.current = null;
    };
    // Done as soon as the data is known to be all there, so the player doesn't stay for the encoding.
    const join = async (job: CopyJob) => {
      let encoded = 0;
      const joining = joinStream({ ...job, upscale }, (progress) => {
        // Never back, when upscaling starts over with another encoder.
        encoded = Math.max(encoded, progress);
        show("encoding", encoded);
      });
      conversion.current = joining;
      try {
        await Promise.race([joining.complete, joining.result]);
      } catch (error) {
        settle(joining);
        throw error;
      }
      starting = false;
      show("encoding", encoded, false, true);
      if (upscale && !attempt.cancelled) emit.current({ type: "converting" });
      return joining;
    };
    const { duration } = mainVideo;
    // The player is starting, until its first data; again after an ad or a failed try.
    let waitingSince = performance.now();
    const startOver = () => {
      waitingSince = performance.now();
      starting = true;
      show("loading", 0, false, true);
    };
    const onProgress = (seconds: number) => {
      if (seconds <= 0) return startOver();
      starting = false;
      show("loading", loadingPart(0, seconds / total));
    };
    const startTimer = setInterval(() => {
      const waited = (performance.now() - waitingSince) / 1000;
      if (starting) show("loading", loadingPart(waited, 0));
    }, START_CHECK_MS);
    const onAd = () => {
      starting = false;
      show("loading", 0, true, true);
      if (!attempt.cancelled) emit.current({ type: "ad" });
    };
    try {
      for (let tries = 1; ; tries++) {
        let loaded = false;
        try {
          const joining = await copyStream(
            { videoId, start, end, duration, quality, codec, size },
            request.copySlot.current,
            join,
            { onProgress, onAd },
            attempt.copying.signal,
          );
          if (!joining) return true;
          loaded = true;
          const mp4 = await joining.result.finally(() => settle(joining));
          if (attempt.cancelled) return true;
          preparing.current = null;
          const fallback = defaultClipName(videoTitleFrom(document.title), start, end);
          saved(mp4, clipFileName(request.name, fallback, "mp4"));
          return true;
        } catch (error) {
          if (attempt.cancelled) return true;
          // Upscaling the same data again would only fail again.
          const retry = tries < COPY_TRIES && !(loaded && upscale);
          const next = retry ? "trying again" : "recording it instead";
          console.warn(`[Clipper for YouTube] Couldn't copy the video; ${next}:`, error);
          if (!retry) return false;
          reached = 0;
          startOver();
        }
      }
    } finally {
      clearInterval(startTimer);
    }
  }

  /**
   * Saves a clip, as a copy if `copy` can. Otherwise it first makes the player hold one quality (see media/playerQuality.ts), because every
   * change makes YouTube reload the video, which cuts a recording off. Then records.
   */
  async function save(request: SaveRequest) {
    if (finish.current || preparing.current) return;
    clearTimeout(savedTimer.current);
    const attempt: Attempt = { cancelled: false, copying: new AbortController() };
    preparing.current = attempt;
    if (await copy(request, attempt)) return;
    if (attempt.cancelled) return;
    setStatus({ state: "preparing" });
    const isStopped = () => attempt.cancelled;
    const source = await request.getSource(isStopped);
    if (attempt.cancelled) return;
    const { video } = source;
    // The panel's own player is small, so on "Auto" it plays a low quality: ask for the one being watched.
    const wanted = request.quality ?? readQuality(mainVideo)?.current ?? null;
    video.pause();
    const held =
      !adShowing(video) && (await holdQuality(video, wanted, request.quality !== null, isStopped));
    if (attempt.cancelled) return;
    // Until a picture is loaded there, Firefox's captured stream has no video track, as if protected.
    const arrived = held && (await seekPaused(video, request.start, () => !attempt.cancelled));
    if (attempt.cancelled) return;
    preparing.current = null;
    if (!held) return fail(adShowing(video) ? "ad" : "quality");
    if (!arrived) {
      logError("seeking to the start", new Error("the video didn't get there"));
      return fail(adShowing(video) ? "ad" : "failed");
    }
    void record(request, source);
  }

  /**
   * `avoidMp4` is set when an MP4 recording just failed (some PCs' hardware H.264 encoder rejects the
   * job, seen in Chrome 154; and a quality change corrupts the file, seen in Chrome 159): the save
   * restarts in WebM and is converted to MP4 afterwards.
   */
  async function record(request: SaveRequest, source: SaveSource, avoidMp4 = false) {
    if (finish.current) return;
    const { start, end } = request;
    const { video, own } = source;
    // Upscaling encodes again, so it starts from the better WebM recording too.
    const webmOnly = avoidMp4 || request.upscale !== null;
    const type = pickRecordingType(
      (mime) => !(webmOnly && mime.startsWith("video/mp4")) && MediaRecorder.isTypeSupported(mime),
    );
    const qualityInfo = readQuality(video);
    const label = labelOf(qualityInfo, qualityInfo?.current ?? null);
    // The page's video may be playing another quality, with another frame rate.
    const currentFps = () => (own ? undefined : frameRate.current.fps) ?? fpsOf(label);
    const capturable = video as CapturableVideo;
    const capture = capturable.captureStream ?? capturable.mozCaptureStream;
    if (!type || !capture) return fail("unsupported");

    const inAd = () => adShowing(video);
    if (inAd()) return fail("ad");

    if (own) {
      // The preview's volume is the user's, and must not end up in the clip.
      video.muted = true;
      video.volume = 1;
    }
    let stream: MediaStream;
    try {
      stream = capture.call(video);
    } catch {
      // Protected (DRM) videos refuse to be captured.
      return fail("protected");
    }
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      stream.getTracks().forEach((track) => track.stop());
      return fail("protected");
    }

    // Firefox's mozCaptureStream moves the sound into the stream; play it back so it's still heard,
    // unless it's the panel's own player, which is meant to be silent.
    let audio: AudioContext | null = null;
    if (!own && !capturable.captureStream && stream.getAudioTracks().length > 0) {
      audio = new AudioContext();
      audio.createMediaStreamSource(stream).connect(audio.destination);
    }

    const total = end - start;
    const createRecorder = () => {
      const { videoWidth, videoHeight } = video;
      const bitrate = videoBitrate(videoWidth, videoHeight, currentFps());
      const created = new MediaRecorder(stream, {
        mimeType: type.mimeType,
        videoBitsPerSecond:
          type.extension === "mp4" ? bitrate : intermediateBitrate(bitrate, total),
        audioBitsPerSecond: AUDIO_BPS,
      });
      created.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      created.onerror = (event) => recordingFailed((event as ErrorEvent).error ?? event);
      return created;
    };
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = createRecorder();
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      void audio?.close();
      return fail("unsupported");
    }
    // MP4 can fail at the encoder even when the browser says it's supported; WebM is the way out.
    const canRetry = type.extension === "mp4";
    const recordingFailed = (cause: unknown) => {
      // Chrome's recorder stops with this error when YouTube reloads the video, sometimes before
      // `emptied` fires. A retry would only be cut off too.
      if ((cause as Error | null)?.name === "InvalidModificationError") return onEmptied();
      if (reloaded) return;
      if (canRetry) return endSave({ kind: "retry", cause });
      logError("recording", cause);
      endSave({ kind: "fail", reason: "failed" });
    };
    let dataTimer: ReturnType<typeof setTimeout> | undefined;

    // What the MP4 needs if this recording is converted: the largest size and bitrate played.
    let firstSize = { width: video.videoWidth, height: video.videoHeight };
    let largestSize = firstSize;
    let mp4Bitrate = 0;
    const needBitrate = (fps?: number) => {
      mp4Bitrate = Math.max(mp4Bitrate, videoBitrate(video.videoWidth, video.videoHeight, fps));
    };
    let frame = 0;
    let onTimeUpdate = () => {};
    let lastQuarter = 0;
    let lastSecond = 0;
    let lastTime = start;
    // Shorts loop: a clip ending at the end of the video would jump back to 0 and fail as skipped.
    const looped = video.loop;

    // Set once YouTube has thrown the video away (another quality, or an ad): it restarts at 0 then,
    // so the other checks would never see the end of the clip.
    let reloaded = false;
    const onEmptied = () => {
      if (reloaded) return;
      reloaded = true;
      setTimeout(
        () => endSave({ kind: "fail", reason: inAd() ? "ad" : "quality-changed" }),
        RELOAD_REASON_MS,
      );
    };
    const onPause = () => {
      if (video.ended || reloaded) return;
      endSave({ kind: "fail", reason: inAd() ? "ad" : own ? "failed" : "paused" });
    };
    const onSeeking = () => {
      if (reloaded) return;
      if (inAd()) return endSave({ kind: "fail", reason: "ad" });
      if (Math.abs(video.currentTime - lastTime) > SKIP_THRESHOLD_S) {
        endSave({ kind: "fail", reason: "skipped" });
      }
    };

    const onResize = () => {
      if (recorder.state === "inactive" || reloaded) return;
      const { videoWidth: width, videoHeight: height } = video;
      // Chrome's MP4 keeps the first size in its header, so later frames of another size are garbage.
      if (canRetry) {
        // A late event for the size already being recorded changes nothing.
        if (width === firstSize.width && height === firstSize.height) return;
        return recordingFailed(new Error("the quality changed while recording"));
      }
      if (width * height > largestSize.width * largestSize.height) largestSize = { width, height };
      needBitrate();
    };

    // Ends this save, once. Everything in `save` goes through it and checks `isCurrent` after waiting,
    // because a stopped or restarted save must not touch the one that replaced it.
    const isCurrent = () => finish.current === endSave;
    const endSave = (outcome: Outcome) => {
      if (!isCurrent()) return;
      finish.current = null;
      video.loop = looped;
      clearTimeout(dataTimer);
      cancelAnimationFrame(frame);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("resize", onResize);
      video.removeEventListener("emptied", onEmptied);
      video.removeEventListener("timeupdate", onTimeUpdate);
      const retry = outcome.kind === "retry" ? { cancelled: false } : null;
      if (retry) pendingRetry.current = retry;
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        void audio?.close();
        if (outcome.kind === "retry") {
          if (retry?.cancelled) return;
          pendingRetry.current = null;
          console.warn(
            "[Clipper for YouTube] MP4 recording failed; saving again in WebM:",
            outcome.cause,
          );
          return void record(request, source, true);
        }
        if (outcome.kind !== "download") return;
        const blob = new Blob(chunks, { type: type.mimeType });
        if (blob.size === 0) {
          // A clip shorter than the data timeout can end before the check runs.
          if (canRetry) return void record(request, source, true);
          logError("recording", new Error("the recording is empty"));
          return fail("failed");
        }
        const recorded = largestSize;
        releaseQuality();
        const fallback = defaultClipName(videoTitleFrom(document.title), start, end);
        const name = (extension: "mp4" | "webm") => clipFileName(request.name, fallback, extension);
        if (type.extension === "mp4") saved(blob, name("mp4"));
        else {
          if (mp4Bitrate === 0) needBitrate(currentFps());
          const lines = linesOf(label) ?? Math.min(recorded.width, recorded.height);
          if (request.upscale !== null && request.upscale > lines) {
            const size = upscaledSize(recorded, lines, request.upscale);
            const bitrate = Math.max(mp4Bitrate, upscaledBitrate(recorded, size, currentFps()));
            convertAndSave(blob, { bitrate, size, upscale: true, preferSoftware: avoidMp4 }, name);
          } else {
            const size = recorded === firstSize ? undefined : recorded;
            convertAndSave(blob, { bitrate: mp4Bitrate, size, preferSoftware: avoidMp4 }, name);
          }
        }
      };
      if (recorder.state !== "inactive") recorder.stop();
      else recorder.onstop?.(new Event("stop"));

      if (
        outcome.kind === "download" ||
        outcome.kind === "retry" ||
        (outcome.kind === "discard" && outcome.pause)
      ) {
        video.pause();
      }
      if (outcome.kind === "fail") fail(outcome.reason);
      // Now rather than in onstop, which could come after the next save has set its own quality.
      if (outcome.kind === "discard") releaseQuality();
      if (outcome.kind === "discard" && outcome.pause) {
        setStatus({ state: "idle" });
        emit.current({ type: "stopped" });
      }
    };

    finish.current = endSave;

    video.loop = false;
    setStatus({ state: "saving", elapsed: 0, total, copying: false, ad: false, progress: 0 });
    // A WebM retry continues the same save, so it isn't announced again.
    if (!avoidMp4) emit.current({ type: "started", total, copying: false });
    video.pause();
    const arrived = await seekPaused(video, start, isCurrent);
    if (!isCurrent()) return;
    if (!arrived) {
      logError("seeking to the start", new Error("the video didn't get there"));
      return endSave({ kind: "fail", reason: "failed" });
    }

    // Seeking can bring in another quality, which needs another bitrate.
    try {
      if (video.videoWidth !== firstSize.width || video.videoHeight !== firstSize.height) {
        firstSize = { width: video.videoWidth, height: video.videoHeight };
        largestSize = firstSize;
        recorder = createRecorder();
      }
      recorder.start(1000);
    } catch (error) {
      return recordingFailed(error);
    }
    video.addEventListener("resize", onResize);
    video.addEventListener("emptied", onEmptied);
    if (canRetry) {
      dataTimer = setTimeout(() => {
        if (chunks.length === 0) recordingFailed(new Error("no data from the MP4 encoder"));
      }, MP4_DATA_TIMEOUT_MS);
    }
    try {
      await video.play();
    } catch (error) {
      // Ending the save pauses the video, which also lands here.
      if (!isCurrent()) return;
      logError("starting playback", error);
      return endSave({ kind: "fail", reason: "failed" });
    }
    if (!isCurrent()) return;
    // Only now: pauses from before playback (like a preview stopping) aren't the user's.
    video.addEventListener("pause", onPause);
    video.addEventListener("seeking", onSeeking);

    const check = () => {
      if (!isCurrent()) return;
      if (inAd()) return endSave({ kind: "fail", reason: "ad" });
      if (reloaded) return;
      if (video.currentTime >= end || video.ended) return endSave({ kind: "download" });
      lastTime = video.currentTime;
      // Re-render about 4 times a second (like timeupdate), not every frame.
      const elapsed = Math.min(Math.max(video.currentTime - start, 0), total);
      const quarter = Math.floor(elapsed * 4);
      if (quarter > lastQuarter) {
        lastQuarter = quarter;
        const fps = currentFps();
        if (fps) needBitrate(fps);
        const progress = elapsed / total;
        setStatus({ state: "saving", elapsed, total, copying: false, ad: false, progress });
        const second = Math.floor(elapsed);
        if (second > lastSecond) {
          lastSecond = second;
          // Not in the last seconds, where it would talk over the end-of-save announcement.
          if (total > ANNOUNCE_EVERY_S && second % ANNOUNCE_EVERY_S === 0 && total - second > 5) {
            emit.current({ type: "progress", elapsed: second, total });
          }
        }
      }
    };
    // Every frame for an exact end. A hidden window draws no frames, so the video's own clock (about 4
    // times a second) takes over there.
    onTimeUpdate = check;
    video.addEventListener("timeupdate", onTimeUpdate);
    frame = requestAnimationFrame(function step() {
      check();
      if (isCurrent()) frame = requestAnimationFrame(step);
    });
  }

  /** "Stop saving": discard the recording (or its conversion) and pause where the video is. */
  function stop() {
    // All of them: while a copied stream is joined, both the attempt and the joining are running.
    const cancelled = [cancelPreparing(), cancelRetry(), cancelConversion()];
    if (cancelled.includes(true)) {
      setStatus({ state: "idle" });
      emit.current({ type: "stopped" });
      return;
    }
    finish.current?.({ kind: "discard", pause: true });
  }

  /** Clears a shown error (a new attempt, or the times changed). */
  function clearFailure() {
    setStatus((current) => (current.state === "failed" ? { state: "idle" } : current));
  }

  return { status, save, stop, clearFailure };
}

/** A save before its recording starts. `copying` stops copyStream. */
interface Attempt {
  cancelled: boolean;
  copying: AbortController;
}

type Outcome =
  | { kind: "download" }
  /** The MP4 encoder failed: clean up and save again in WebM. */
  | { kind: "retry"; cause: unknown }
  | { kind: "discard"; pause: boolean }
  | { kind: "fail"; reason: SaveFailure };

// A save that fails for an unexpected reason shows "Couldn't save the video"; this keeps the cause
// findable in the page's console.
function logError(step: string, error: unknown) {
  console.error(`[Clipper for YouTube] Save video failed while ${step}:`, error);
}

function downloadFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  // Firefox only follows links that are in the document.
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_MS);
}

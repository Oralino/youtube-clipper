import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { checkClipForm, type FieldError } from "../lib/clipForm.ts";
import { codecOf, labelOf, linesOf, upscaleTargets } from "../lib/quality.ts";
import { defaultClipName, MAX_NAME_LENGTH, videoTitleFrom } from "../lib/recording.ts";
import { STRINGS } from "../lib/strings.ts";
import { formatTime } from "../lib/time.ts";
import { defaultRange, type Range } from "../lib/trim.ts";
import { readQuality } from "../media/playerQuality.ts";
import Icon from "./Icon.tsx";
import MenuPage from "./MenuPage.tsx";
import MenuRow from "./MenuRow.tsx";
import OptionList from "./OptionList.tsx";
import PanelBackdrop from "./PanelBackdrop.tsx";
import PreviewPane from "./PreviewPane.tsx";
import SaveVideo, { isSaving } from "./SaveVideo.tsx";
import TimeField from "./TimeField.tsx";
import TrimBar from "./TrimBar.tsx";
import useClipRecorder, { type SaveEvent, type SaveSource } from "./useClipRecorder.ts";

interface ClipPanelProps {
  video: HTMLVideoElement;
  videoId: string;
  onClose: () => void;
}

type Page = "main" | "quality" | "upscale" | "name";

const ERROR_TEXT: Record<FieldError, string> = {
  "unreadable-time": STRINGS.panel.errorUnreadableTime,
  "end-before-start": STRINGS.panel.errorEndBeforeStart,
  "outside-video": STRINGS.panel.errorOutsideVideo,
};
const ERROR_ID = "clip-time-error";
const ANNOUNCE_MS = 2000;
// Long enough for screen readers to notice the live region emptied before the new text arrives.
const ANNOUNCE_GAP_MS = 100;
const SOURCE_CHECK_MS = 100;

export default function ClipPanel({ video, videoId, onClose }: ClipPanelProps) {
  const duration = useVideoDuration(video);
  // The last valid times: the trim bar keeps showing them while a field holds something unreadable.
  const [clip, setClip] = useState(() => defaultRange(video.currentTime, video.duration));
  const [startText, setStartText] = useState(() => formatTime(clip.start));
  const [endText, setEndText] = useState(() => formatTime(clip.end));
  const [fileName, setFileName] = useState("");
  const [quality, setQuality] = useState<string | null>(null);
  const [upscale, setUpscale] = useState<number | null>(null);
  const [page, setPage] = useState<Page>("main");
  // Errors show only once a field has been left or filled from the video, not while typing.
  const [touched, setTouched] = useState({ start: false, end: false });
  // Whether the preview has a player of its own; false once that turned out not to load.
  const [ownPlayer, setOwnPlayer] = useState(true);
  const [scrubTo, setScrubTo] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const panel = useRef<HTMLElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const previewTime = useRef(0);
  // For saves: the preview's video once loaded, and whether it turned out not to load.
  const ownVideo = useRef<HTMLVideoElement | null>(null);
  const ownUnavailable = useRef(false);
  const copySlot = useRef<HTMLDivElement | null>(null);
  // Whether the page's video goes on by itself after a drag, or once the panel is done with it.
  const resumeAfterDrag = useRef(false);
  const resumeMain = useRef(false);
  const announceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saver = useClipRecorder(video, handleSaveEvent);
  const saving = isSaving(saver.status);
  const qualityInfo = useQuality(video);

  const { startError, endError, range } = checkClipForm(startText, endText, duration);
  const error = (touched.start && startError) || (touched.end && endError) || null;
  // Shows the automatic name, so leaving the field empty holds no surprise.
  const videoTitle = videoTitleFrom(document.title);
  const automaticName = range ? defaultClipName(videoTitle, range.start, range.end) : videoTitle;
  const currentLabel = labelOf(qualityInfo, qualityInfo?.current ?? null);
  const savedQuality = quality ?? qualityInfo?.current ?? null;
  const savedLines = linesOf(quality === null ? currentLabel : labelOf(qualityInfo, quality));
  const upscaleOptions = upscaleTargets(savedLines);
  // The player's quality can rise above the chosen size; then there's nothing left to upscale.
  const upscaleTo = upscale !== null && upscaleOptions.includes(upscale) ? upscale : null;
  // Copying skips re-encoding, so it applies only without upscaling and on finite-duration videos.
  const copyCodec =
    upscaleTo === null && Number.isFinite(duration) ? codecOf(qualityInfo, savedQuality) : null;

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(".trim-start")?.focus({ focusVisible: false });
    return () => clearTimeout(announceTimer.current);
  }, []);

  useEffect(() => {
    if (page === "name") nameInput.current?.focus();
  }, [page]);

  // The preview plays as soon as the panel opens, so the page's video pauses. It goes on when the panel
  // closes or a save starts, but only if nobody touched it in between.
  useEffect(() => {
    if (!video.paused) {
      video.pause();
      resumeMain.current = true;
    }
    const forget = () => (resumeMain.current = false);
    video.addEventListener("play", forget);
    video.addEventListener("seeking", forget);
    return () => {
      video.removeEventListener("play", forget);
      video.removeEventListener("seeking", forget);
      if (resumeMain.current) video.play().catch(() => {});
      resumeMain.current = false;
    };
  }, [video]);

  function setTime(field: "start" | "end", text: string) {
    const start = field === "start" ? text : startText;
    const end = field === "end" ? text : endText;
    setTimes(start, end);
  }

  function setTimes(start: string, end: string) {
    setStartText(start);
    setEndText(end);
    const result = checkClipForm(start, end, duration);
    if (result.range) setClip(result.range);
    // A save error is about the old times.
    saver.clearFailure();
    return result;
  }

  // An error appears once focus has moved on, so it's also announced or it would go unheard.
  function leaveField(field: "start" | "end") {
    const next = { ...touched, [field]: true };
    setTouched(next);
    announceError(next, checkClipForm(startText, endText, duration));
  }

  function fillFromVideo(field: "start" | "end") {
    // The page's video, not the preview, which only plays what's already in the clip.
    const time = Math.floor(video.currentTime);
    // A start past the end takes the clip along, instead of only showing an error.
    const end = field === "end" ? time : time >= clip.end ? time + (clip.end - clip.start) : null;
    const limit = Number.isFinite(duration) ? Math.floor(duration) : Infinity;
    const result = setTimes(
      field === "start" ? formatTime(time) : startText,
      end === null ? endText : formatTime(Math.min(end, limit)),
    );
    const next = { ...touched, [field]: true };
    setTouched(next);
    announceError(next, result);
  }

  function announceError(
    shown: { start: boolean; end: boolean },
    result: { startError: FieldError | null; endError: FieldError | null },
  ) {
    const first = (shown.start && result.startError) || (shown.end && result.endError);
    if (first) announce(ERROR_TEXT[first]);
  }

  function getPlayhead() {
    return ownPlayer ? previewTime.current : video.currentTime;
  }

  function trimTo(next: Range, at: number) {
    setClip(next);
    setStartText(formatTime(next.start));
    setEndText(formatTime(next.end));
    saver.clearFailure();
    if (!ownPlayer) video.currentTime = at;
    else if (scrubTo !== null) setScrubTo(at);
  }

  function startDrag(at: number) {
    setScrubTo(at);
    if (ownPlayer) return;
    resumeAfterDrag.current = !video.paused;
    video.pause();
  }

  function endDrag() {
    setScrubTo(null);
    if (ownPlayer) return;
    if (resumeAfterDrag.current) video.play().catch(() => {});
    resumeAfterDrag.current = false;
  }

  function letMainGoOn() {
    if (resumeMain.current) video.play().catch(() => {});
    resumeMain.current = false;
  }

  function startSaving() {
    if (!range) return;
    if (ownPlayer) letMainGoOn();
    void saver.save({ ...range, name: fileName, quality, upscale: upscaleTo, getSource, copySlot });
  }

  /** The panel's own player for a save, or the page's video if that one can't load. */
  async function getSource(isStopped: () => boolean): Promise<SaveSource> {
    while (!isStopped() && !ownUnavailable.current) {
      // Waits first, so PreviewPane has seen that a save is on and no longer drives the player.
      await new Promise((resolve) => setTimeout(resolve, SOURCE_CHECK_MS));
      if (ownVideo.current) return { video: ownVideo.current, own: true };
    }
    return { video, own: false };
  }

  function handleSaveEvent(event: SaveEvent) {
    if (event.type === "started") {
      announce(
        event.copying
          ? STRINGS.save.announceStartCopy
          : STRINGS.save.announceStart(formatTime(event.total)),
      );
    } else if (event.type === "ad") announce(STRINGS.save.announceAd);
    else if (event.type === "progress") {
      announce(STRINGS.save.announceProgress(formatTime(event.elapsed), formatTime(event.total)));
    } else if (event.type === "converting") {
      announce(
        upscaleTo === null ? STRINGS.save.announceConverting : STRINGS.save.announceUpscaling,
      );
    } else if (event.type === "saved") announce(STRINGS.save.announceSaved);
    else if (event.type === "stopped") announce(STRINGS.save.announceStopped);
    else announce(STRINGS.save.errors[event.reason]);
  }

  function announce(text: string) {
    // Empty first, so repeating the same message within a few seconds is still read out.
    setAnnouncement("");
    clearTimeout(announceTimer.current);
    announceTimer.current = setTimeout(() => {
      setAnnouncement(text);
      announceTimer.current = setTimeout(() => setAnnouncement(""), ANNOUNCE_MS);
    }, ANNOUNCE_GAP_MS);
  }

  /** Back to the main page, with focus on the row that opened the other one. */
  function closePage() {
    const from = page;
    setPage("main");
    requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLElement>(`[data-row="${from}"] button`)?.focus(),
    );
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    if (page === "main") onClose();
    else closePage();
  }

  return (
    <section
      ref={panel}
      className="panel"
      data-wide={ownPlayer || undefined}
      aria-labelledby="clip-panel-heading"
      onKeyDown={handleKeyDown}
    >
      <PanelBackdrop video={video} />
      {ownPlayer && (
        <PreviewPane
          videoId={videoId}
          mainVideo={video}
          range={clip}
          saving={
            saving &&
            saver.status.state !== "converting" &&
            !(saver.status.state === "saving" && saver.status.copying)
          }
          ownVideo={ownVideo}
          copySlot={copySlot}
          covered={saver.status.state === "saving" && saver.status.ad}
          scrubTo={scrubTo}
          onTime={(time) => {
            previewTime.current = time;
          }}
          onUnavailable={() => {
            ownUnavailable.current = true;
            setOwnPlayer(false);
            letMainGoOn();
          }}
        />
      )}
      <div className="body">
        {page === "main" && (
          <div className="page">
            <div className="header">
              <h2 id="clip-panel-heading" className="title">
                {STRINGS.panel.heading}
              </h2>
              {range && (
                <span className="length">
                  <span className="visually-hidden">{STRINGS.panel.clipLength} </span>
                  {formatTime(range.end - range.start)}
                </span>
              )}
              <button
                type="button"
                className="icon-button close"
                aria-label={STRINGS.panel.close}
                onClick={onClose}
              >
                <Icon name="close" size={24} />
              </button>
            </div>
            <div className="scroll">
              <TrimBar
                range={clip}
                duration={duration}
                locked={saving}
                getPlayhead={getPlayhead}
                onChange={trimTo}
                onDragStart={startDrag}
                onDragEnd={endDrag}
              />
              <div className="times">
                <TimeField
                  label={STRINGS.panel.start}
                  value={startText}
                  errorId={touched.start && startError ? ERROR_ID : null}
                  useCurrentName={STRINGS.panel.useCurrentTimeForStart}
                  locked={saving}
                  onChange={(text) => setTime("start", text)}
                  onBlur={() => leaveField("start")}
                  onUseCurrent={() => fillFromVideo("start")}
                />
                <TimeField
                  label={STRINGS.panel.end}
                  value={endText}
                  errorId={touched.end && endError ? ERROR_ID : null}
                  useCurrentName={STRINGS.panel.useCurrentTimeForEnd}
                  locked={saving}
                  onChange={(text) => setTime("end", text)}
                  onBlur={() => leaveField("end")}
                  onUseCurrent={() => fillFromVideo("end")}
                />
              </div>
              {error && (
                <p id={ERROR_ID} className="field-error time-error">
                  {ERROR_TEXT[error]}
                </p>
              )}
              <div data-row="quality">
                <MenuRow
                  icon="quality"
                  label={STRINGS.panel.quality}
                  value={labelOf(qualityInfo, quality) ?? STRINGS.panel.qualitySame(currentLabel)}
                  disabled={saving || !qualityInfo}
                  onOpen={() => setPage("quality")}
                />
              </div>
              <div data-row="upscale">
                <MenuRow
                  icon="upscale"
                  label={STRINGS.panel.upscale}
                  value={
                    upscaleTo === null
                      ? STRINGS.panel.upscaleOff
                      : STRINGS.panel.upscaleTo(upscaleTo)
                  }
                  disabled={saving || upscaleOptions.length === 0}
                  onOpen={() => setPage("upscale")}
                />
              </div>
              <div data-row="name">
                <MenuRow
                  icon="name"
                  label={STRINGS.panel.fileName}
                  value={fileName.trim() || STRINGS.panel.fileNameAutomatic}
                  disabled={saving}
                  onOpen={() => setPage("name")}
                />
              </div>
            </div>
            <SaveVideo
              status={saver.status}
              available={range !== null}
              length={range ? range.end - range.start : null}
              upscale={upscaleTo}
              copyCodec={copyCodec}
              ownPlayer={ownPlayer}
              onSave={startSaving}
              onStop={saver.stop}
            />
          </div>
        )}
        {page === "quality" && qualityInfo && (
          <MenuPage
            title={STRINGS.panel.quality}
            note={STRINGS.panel.qualityNote}
            onBack={closePage}
          >
            <OptionList<string | null>
              label={STRINGS.panel.quality}
              selected={quality}
              options={[
                { value: null, label: STRINGS.panel.qualitySame(currentLabel) },
                ...qualityInfo.options.map((option) => ({
                  value: option.quality,
                  label: option.label,
                })),
              ]}
              onSelect={(value) => {
                setQuality(value);
                saver.clearFailure();
                closePage();
              }}
            />
          </MenuPage>
        )}
        {page === "upscale" && (
          <MenuPage
            title={STRINGS.panel.upscale}
            note={STRINGS.panel.upscaleNote}
            onBack={closePage}
          >
            <OptionList<number | null>
              label={STRINGS.panel.upscale}
              selected={upscaleTo}
              options={[
                { value: null, label: STRINGS.panel.upscaleOff },
                ...upscaleOptions.map((lines) => ({
                  value: lines,
                  label: STRINGS.panel.upscaleSize(lines),
                })),
              ]}
              onSelect={(value) => {
                setUpscale(value);
                closePage();
              }}
            />
          </MenuPage>
        )}
        {page === "name" && (
          <MenuPage
            title={STRINGS.panel.fileName}
            note={STRINGS.panel.fileNameNote}
            onBack={closePage}
          >
            <div className="name-field">
              <input
                ref={nameInput}
                className="name-input"
                type="text"
                aria-label={STRINGS.panel.fileName}
                autoComplete="off"
                spellCheck={false}
                maxLength={MAX_NAME_LENGTH}
                placeholder={automaticName}
                value={fileName}
                onChange={(event) => setFileName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  // Or the same key press would also press the row that gets focus.
                  event.preventDefault();
                  closePage();
                }}
              />
            </div>
          </MenuPage>
        )}
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </section>
  );
}

/** What the player offers and plays, re-read whenever YouTube loads or resizes the video. */
function useQuality(video: HTMLVideoElement) {
  const [info, setInfo] = useState(() => readQuality(video));
  useEffect(() => {
    const update = () => setInfo((known) => readQuality(video) ?? known);
    video.addEventListener("resize", update);
    video.addEventListener("playing", update);
    return () => {
      video.removeEventListener("resize", update);
      video.removeEventListener("playing", update);
    };
  }, [video]);
  return info;
}

/** The video's length in seconds; NaN until its metadata loads. */
function useVideoDuration(video: HTMLVideoElement): number {
  const [duration, setDuration] = useState(video.duration);
  useEffect(() => {
    const update = () => setDuration(video.duration);
    video.addEventListener("durationchange", update);
    return () => video.removeEventListener("durationchange", update);
  }, [video]);
  return duration;
}

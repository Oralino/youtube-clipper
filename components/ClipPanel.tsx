import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { checkClipForm, type FieldError } from "../lib/clipForm.ts";
import { labelOf, linesOf, upscaleTargets } from "../lib/quality.ts";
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
import usePreviewLoop from "./usePreviewLoop.ts";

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
  const [previewing, setPreviewing] = useState(false);
  // The preview's own player: loaded on first use, or given up on (then the page's video loops).
  const [previewPlayer, setPreviewPlayer] = useState<"unused" | "loaded" | "unavailable">("unused");
  const [scrubTo, setScrubTo] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const panel = useRef<HTMLElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const previewTime = useRef(0);
  // Whether the page's video goes on by itself after a drag or the preview.
  // For saves: the preview's video once loaded, and whether it turned out not to load.
  const ownVideo = useRef<HTMLVideoElement | null>(null);
  const ownUnavailable = useRef(false);
  const [ownAd, setOwnAd] = useState(false);
  const resumeAfterDrag = useRef(false);
  const resumeAfterPreview = useRef(false);
  const announceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saver = useClipRecorder(video, handleSaveEvent);
  const saving = isSaving(saver.status);
  const qualityInfo = useQuality(video);

  const { startError, endError, range } = checkClipForm(startText, endText, duration);
  const error = (touched.start && startError) || (touched.end && endError) || null;
  // Shows the automatic name, so leaving the field empty holds no surprise.
  const videoTitle = videoTitleFrom(document.title);
  const automaticName = range ? defaultClipName(videoTitle, range.start, range.end) : videoTitle;
  // An invalid range ends the preview; it doesn't resume by itself when the range is fixed.
  if (previewing && !range) setPreviewing(false);
  const ownPlayer = previewPlayer !== "unavailable";
  usePreviewLoop(
    video,
    range?.start ?? null,
    range?.end ?? null,
    previewing && !ownPlayer && scrubTo === null,
    () => setPreviewing(false),
  );

  const currentLabel = labelOf(qualityInfo, qualityInfo?.current ?? null);
  const savedLines = linesOf(quality === null ? currentLabel : labelOf(qualityInfo, quality));
  const upscaleOptions = upscaleTargets(savedLines);
  // The player's quality can rise above the chosen size; then there's nothing left to upscale.
  const upscaleTo = upscale !== null && upscaleOptions.includes(upscale) ? upscale : null;

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(".trim-start")?.focus({ focusVisible: false });
    return () => clearTimeout(announceTimer.current);
  }, []);

  useEffect(() => {
    if (page === "name") nameInput.current?.focus();
  }, [page]);

  // The page's video goes on after the preview only if nobody touched it in between.
  useEffect(() => {
    const forget = () => (resumeAfterPreview.current = false);
    video.addEventListener("play", forget);
    video.addEventListener("seeking", forget);
    return () => {
      video.removeEventListener("play", forget);
      video.removeEventListener("seeking", forget);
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
    const time = Math.floor(getPlayhead());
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
    return previewing && ownPlayer ? previewTime.current : video.currentTime;
  }

  function trimTo(next: Range, at: number) {
    setClip(next);
    setStartText(formatTime(next.start));
    setEndText(formatTime(next.end));
    saver.clearFailure();
    if (previewing && ownPlayer) {
      if (scrubTo !== null) setScrubTo(at);
    } else video.currentTime = at;
  }

  function startDrag(at: number) {
    setScrubTo(at);
    if (previewing && ownPlayer) return;
    resumeAfterDrag.current = !video.paused;
    video.pause();
  }

  function endDrag() {
    setScrubTo(null);
    if (previewing && ownPlayer) return;
    if (resumeAfterDrag.current) video.play().catch(() => {});
    resumeAfterDrag.current = false;
  }

  function togglePreview() {
    if (!range || saving) return;
    if (previewing) stopPreview();
    else {
      const wasPlaying = !video.paused;
      if (ownPlayer) {
        video.pause();
        setPreviewPlayer("loaded");
      }
      resumeAfterPreview.current = ownPlayer && wasPlaying;
      previewTime.current = range.start;
      setPreviewing(true);
    }
  }

  function stopPreview() {
    setPreviewing(false);
    if (resumeAfterPreview.current) video.play().catch(() => {});
    resumeAfterPreview.current = false;
  }

  function startSaving() {
    if (!range) return;
    stopPreview();
    if (ownPlayer) setPreviewPlayer("loaded");
    void saver.save({ ...range, name: fileName, quality, upscale: upscaleTo, getSource });
  }

  /** The panel's own player for a save, or the page's video if that one can't load. */
  async function getSource(isStopped: () => boolean): Promise<SaveSource> {
    while (!isStopped() && !ownUnavailable.current) {
      if (ownVideo.current) return { video: ownVideo.current, own: true };
      await new Promise((resolve) => setTimeout(resolve, SOURCE_CHECK_MS));
    }
    return { video, own: false };
  }

  function handleSaveEvent(event: SaveEvent) {
    if (event.type === "started") announce(STRINGS.save.announceStart(formatTime(event.total)));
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
      data-wide={(ownPlayer && (previewing || (saving && ownAd))) || undefined}
      aria-labelledby="clip-panel-heading"
      onKeyDown={handleKeyDown}
    >
      <PanelBackdrop video={video} />
      {previewPlayer === "loaded" && (
        <PreviewPane
          videoId={videoId}
          mainVideo={video}
          range={clip}
          open={previewing}
          saving={saving && saver.status.state !== "converting"}
          ownVideo={ownVideo}
          onAd={setOwnAd}
          scrubTo={scrubTo}
          onTime={(time) => {
            previewTime.current = time;
          }}
          onUnavailable={() => {
            ownUnavailable.current = true;
            setPreviewPlayer("unavailable");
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
              <button
                type="button"
                className="row"
                role="switch"
                aria-checked={previewing}
                aria-disabled={!range || saving}
                onClick={togglePreview}
              >
                <Icon name="loop" size={24} />
                {STRINGS.panel.preview}
                <span className="switch" />
              </button>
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

# ARCHITECTURE.md
How the extension works. What it must do is in `REQUIREMENTS.md`; how it looks is in `DESIGN.md`.

## Stack
WXT 0.21 (Vite) building Manifest V3 for Firefox and Chrome · TypeScript (strict) · React 19 · plain
CSS with custom properties · Vitest · [Mediabunny](https://mediabunny.dev) (MPL-2.0, unmodified) for
copying YouTube's stream into an MP4, and converting WebM recordings (Firefox, and Chrome's fallback) · Node 24 + npm. No backend, no storage, no API keys.

## Layout
```
entrypoints/
  youtube.content/     content script on www/m.youtube.com: index.ts (navigation), clipButton.ts (player),
                       shortsButton.ts (Shorts action bar), clipPanel.tsx
  capture.content.ts   page world, only in the hidden frame of a save: keeps the data YouTube's player loads
  player.content.ts    page world: reads and sets the player's quality
  background.ts        background page (Firefox) / service worker (Chrome): joins and converts to MP4
components/            React panel: ClipPanel, TimeField, SaveVideo, Icon, TrimBar, PreviewPane, PanelBackdrop, menu parts, useClipRecorder
lib/                   pure, unit-tested logic: time, clipForm, recording (format, bitrate, file names), videoId, strings
media/                 browser-only media work: copyStream, copyToMp4 (copies; cleanStart and upscaleClip encode with
                       encodeFrames), convertToMp4 (recordings), upscaler and trueColours (WebGL, on webgl.ts)
brain/                 project docs: product/, design/, engineering/, work/ (see CLAUDE.md)
assets/icon/           icon SVG sources (icon.svg for 48–128px, pixel-snapped icon-small.svg for 16–32px)
assets/screenshots/    README screenshot of the add-ons manager
assets/store/          pictures and icon for addons.mozilla.org, also in the README
public/icon/           icon PNGs rendered from the SVGs
wxt.config.ts          manifest (name, gecko ID and data-collection "none" for Firefox only), dev reload hook
```

## Data flow
1. **Navigation** (`index.ts`): on `wxt:locationchange` and YouTube's `yt-navigate-finish`,
   `getVideoPage` tells a watch page from a Short (`/shorts/<id>`) on www.youtube.com, and the matching
   button shows. A video change (including scrolling to the next Short) closes the panel immediately,
   which discards any save in progress.
2. **Clip button** (`clipButton.ts`): plain DOM with YouTube's `.ytp-button`, mounted first in the right
   controls by WXT's integrated UI with `autoMount`; it survives YouTube rebuilding the player.
   On Shorts, `shortsButton.ts` builds an action-bar item instead and keeps it in the current bar with
   a page MutationObserver (checked once per frame), because YouTube swaps the bar for a new one on
   every Short and autoMount can't see that.
3. **Panel** (`clipPanel.tsx`): a WXT shadow-root UI, so styles can't leak either way. Watch pages:
   appended to `#movie_player`. Shorts: appended to the `#player-container` around `#shorts-player`,
   positioned over it at `z-index: 2` with `pointer-events: none` except on the panel (see YouTube
   facts). Key and mouse events are isolated at the shadow host, because YouTube's shortcuts would
   otherwise act on them (typing "5" seeks to 50%; arrows change Shorts). Hidden with `data-ad` while
   the player (`.html5-video-player`) has `ad-showing`.
4. **Preview** (`PreviewPane`): the watch page of the same video in a small same-origin iframe, reduced
   to its `<video>` with an injected style and driven from here, so the page's own video isn't touched.
   It loads when the panel opens and waits paused at the clip's start; the page's video plays on. It's silent while the page's video plays, until `PreviewVolume` sets
   its sound (kept until the page is reloaded). A recording runs muted at full volume, whatever was set. If it isn't ready in
   15s, the panel goes on without a preview.
   **Quality** (`media/playerQuality.ts`): the player's methods exist only in the page's world, so
   `player.content.ts` (`world: "MAIN"`) calls them, and the two talk with DOM events carrying JSON
   strings. Before a save, `holdQuality` sets the chosen quality (or pins the one playing, so "Auto"
   can't change it) and waits until it's ready; `releaseQuality` puts the user's setting back, also on
   `pagehide`, since YouTube remembers it.
5. **Save video, exact copy** (`useClipRecorder.copy`): tried first, unless the video is live or YouTube lists
   no copyable format for the quality. Only the start is encoded (or everything, with Upscale).
   - `copyStream` puts the watch page in a same-origin frame, unseen in the preview pane, whose name tells `capture.content.ts`
     which format to allow. That script makes the browser claim only that format and AAC, and keeps every
     piece given to `SourceBuffer`. The format is H.264 if the quality has it (up to 1080p), else VP9, else
     AV1 (`copyCodec`); HDR is left out.
   - The frame's player is set to the quality and jumps ahead whenever a stretch is loaded, so this takes
     seconds. Only the data of the media source playing at the end is used, and none while an ad shows.
   - An ad there is waited out. The frame is then visible and usable over the preview, so the user can skip it
     (`onAd`). Afterwards the player has a new source, so loading starts again.
   - `copyToMp4` (Firefox: in the background page) picks the packets from the keyframe before the start up
     to the end. It throws on any gap, repeat, wrong size or other sound format. Once the data is known to be
     complete the player goes, before any encoding (`CopyConversion.complete`).
   - `cleanStart` (H.264 and VP9): a start between keyframes needs frames from before it, and VLC shows those
     even when an edit list hides them. So the frames from the start to YouTube's next keyframe are decoded
     and encoded with WebCodecs, and the file starts with a keyframe of its own. The rest isn't touched. The
     encoder's header gets YouTube's colour description, or the colours would change where the parts meet
     (`lib/h264.ts`; for VP9 4 bits in each keyframe, `lib/vp9.ts`). It gives up when it would take over 45 s.
     Firefox's VP9 encoder is slow, so there up to four parts are encoded at the same time.
   - The panel shows one percentage for all of it (`lib/saveProgress.ts`).
   - With **Upscale** on, `upscaleClip` decodes, enlarges (`upscaler.ts`) and encodes every frame as H.264
     instead, in the same background job in Firefox. The sound is still copied. If it fails, the clip is recorded.
   - AV1, and the others if `cleanStart` fails, keep the earlier frames, hidden by an edit list and lasting one
     tick (1/57600 s) each, because older Firefox versions ignore edit lists too (bug 1735300).
   - The preview and the page's video aren't used. If any of it fails, it's tried once more with a fresh player; then
     the clip is recorded as below. The reasons go to the console.
6. **Save video, recording** (the fallback): records the preview's player, muted (a muted video still records
   its sound), so the page's video can be watched, paused or skipped meanwhile. Only if it doesn't load is the page's
   video recorded; then pausing or skipping it stops the save. It uses `captureStream()` (or `mozCaptureStream()` in Firefox, whose
   audio is routed back through an AudioContext so it's still heard), then MediaRecorder at a bitrate
   scaled to the playing resolution and frame rate (~0.1 bits per pixel per frame, 192 kbps audio).
   The frame rate is measured from the video's decoded-frame counter while the panel is open
   (`FrameRateMeter`, leaving out ads), and taken as 60 until a second has played: the captured track's own value is
   missing in Firefox and always 30 for a paused video in Chrome. A WebM that will be converted is
   recorded at twice the MP4's bitrate (at least enough for 1080p60, but held to about 500 MB for long
   clips), so encoding twice loses little. It
   seeks to start, plays in real time, and stops at end. Pausing, seeking more than 1s, or an ad fails
   the save with a reason. The video's `loop` (set on Shorts) is switched off while saving, so a clip
   ending at the end of the video ends there instead of jumping back to 0. A quality change makes
   YouTube reload the video (`emptied`), which cuts the recording off, so the save then fails with a
   reason; before 1.1.2 it hung.
7. **Format of recordings:** Chromium records MP4 (H.264/AAC) and downloads it directly. If the MP4 recorder errors,
   delivers no data within 2.5s, or ends empty, the save restarts in WebM. Some PCs' hardware H.264
   encoder rejects the job even though `isTypeSupported` says yes: seen on Chrome 154 as `EncodingError`
   with 0 bytes, 2026-09-24. The same restart happens when the
   video's resolution changes while recording MP4, because Chrome's file then can't be decoded after
   the change (Chrome 159, 2026-12-30). Firefox always records WebM (VP8/Opus). WebM recordings are converted with
   `convertToMp4` (Mediabunny file conversion with WebCodecs: H.264 with `fit: "contain"` at the largest
   resolution played, for mid-clip changes; AAC if available, otherwise Opus copied):
   - **Firefox:** in the background page, over a runtime port (disconnecting cancels). Conversion
     failed in Firefox's content script.
     The content script sends a keep-alive message every 10 seconds: Firefox closes a background page
     after 30 seconds without extension events, even mid-conversion.
     `SteadyEncoder` restarts Firefox's H.264 encoder every 2 seconds: its rate control only holds the
     average over the whole file, so after a busy second the rest got too little and turned into blocks.
     It ignores `bitrateMode` and quantizers. Chrome's encoder doesn't need this (measured 2026-12-30).
   - **Chrome:** in the content script with the software encoder, since the background is a service
     worker whose port can't carry the file. The choice is made at build time
     (`import.meta.env.FIREFOX`), so Mediabunny is only in Chrome's content script.

   With **Upscale** on, both browsers record WebM and upscale during the conversion. `media/upscaler.ts`, also
   used for copies, enlarges (Catmull-Rom) and sharpens (contrast-adaptive) every frame with WebGL 2.

   If the conversion fails, the WebM is downloaded instead.
8. **Download:** a temporary `<a download>` blob link, named by `clipFileName` (typed name or
   `<title> (<start>-<end>)`, cleaned for Windows, capped at 80 characters, keeping the range).

## YouTube facts (verified 2026-09-24)
- **Trusted Types** are enforced: `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write`
  throw. Build DOM (and SVG icons) with `createElement(NS)`; React is fine.
- The current player splits `.ytp-right-controls` into `-left` and `-right` groups; older players are
  flat. Both are handled. Page-level CSS uses the `clip-ext-` prefix.
- YouTube's tooltip doesn't attach to injected buttons, so the button has its own.

## YouTube Shorts facts (verified 2026-09-25, desktop)
- One player, `#shorts-player` (a `.html5-video-player`), inside `ytd-reel-video-renderer
  #player-container`; its `<video>` has `loop`. Scrolling keeps the player, the video, the reel and
  YouTube's overlay, rebuilds the action bar, and fires `yt-navigate-finish`.
- The player is its own stacking context (`position: relative; z-index: 0`), and YouTube's Shorts
  overlay (`ytd-reel-player-overlay-renderer`, `z-index: 1`) covers it: controls at the top, title and
  channel at the bottom. Anything inside the player is underneath that overlay.
- The action bar (`reel-action-bar-view-model`) is a flex column: Like/Dislike, Comments, Share, Remix
  (`button-view-model` items, 8px bottom padding each) and the sound thumbnail. The buttons' names are
  translated, so ours is placed by position (before the last `button-view-model`).
- YouTube's colour variables there are hashed per build; the dark theme is `html[dark]`.
- The page's `<video>` is used directly for seeking and playback.

## YouTube player facts (verified 2026-12-30, watch pages and Shorts, both browsers)
- `getAvailableQualityData`, `getPlaybackQuality`, `getPreferredQuality` and `setPlaybackQualityRange`
  on the player element read and set the quality. They are undocumented: without them the Quality row is
  disabled and saving uses whatever plays. A set quality is stored in `yt-player-quality`.
- A change by hand reloads the video: `emptied`, `resize`, then a seek back to the same time.
- After a quality change only the part from the current time on is loaded, and a seek to just before it
  can hang for good (`readyState` 1), with `currentTime` or the player's `seekTo`. That is where a clip of
  something just watched starts. Landing 12s earlier first loads through it: `media/seek.ts`.
- In a hidden or covered window YouTube loads nothing for a paused video, and the browser draws no
  frames, so saving never relies on `requestAnimationFrame` alone.
- The embedded player (`/embed/<id>`) refuses to run inside youtube.com (error 152), and the
  youtube-nocookie.com one never loads there. The watch page in a frame works.

## YouTube stream facts (verified 2026-12-30, both browsers)
- Up to 1080p there's H.264 in MP4 pieces; above that VP9 in WebM pieces, and for some videos AV1. Sound is
  AAC or Opus. `getPlayerResponse().streamingData.adaptiveFormats` lists them (undocumented).
- Each quality change makes a new `MediaSource`. The pieces carry the video's own times.
- `buffered` already counts a piece that's still coming in.
- YouTube's player doesn't start in Firefox when only AV1 is allowed, and Chrome wasn't offered AV1 above
  1080p.
- In a covered window Firefox runs timers about every 2 seconds, and a 2160p player can report no size.
- Picture and sound can end a fraction of a second apart at the end of a video.
- The watch page in a frame (preview or copy) sometimes reloads itself. A video of the discarded page still has
  `isConnected` true, so compare it with the one in the frame.

## WebCodecs facts (verified 2026-12-31)
- Firefox gives decoded frames as RGB, always converted with the BT.709 formula, and its encoder turns them
  back with another one. Chrome's hardware H.264 encoder (used up to 4K30 on the test PC) stretches the
  brightness range of a canvas: dark parts darker, light ones lighter. So neither encoder is given RGB:
  `trueColours.ts` makes the YUV itself.
- Firefox mixes up a `VideoFrame` made from planes with a longer `stride` than the width.
- Firefox's VP9 encoder leaves out the colour description. In "quality" mode it's many times slower than in
  "realtime" at 4K, and no better at the bitrate used here.
- Timers are slowed down in a hidden tab, codec events aren't: `encodeFrames` waits for the events.
- Speed on the owner's PC: 10 s of 1080p60 to 4K takes about 8 s in Firefox and 10 s in Chrome; the start of a
  4K60 clip (3 s to encode, detailed video) about 5 s in Chrome and 12 to 15 s in Firefox, where one encoder
  alone took 33 s.
- Firefox's encoder gives each frame the time of the next one, and its `avcC` has a byte too many in the SPS;
  the headers inside the data are right.
- Chrome's decoder crashes the tab when many frames are kept open.

## Permissions and manifest
Content scripts on `*://www.youtube.com/*` and `*://m.youtube.com/*` (the buttons show on www only), two
more on www in the page's own world (`world: "MAIN"`: one for the quality, one in all frames for copying,
which does nothing outside our frame), a background script, and no other permissions. The Firefox gecko ID is a random UUID; never change it
after the first AMO upload.

## Dev tooling quirks
- A `server:created` hook in `wxt.config.ts` makes content-script changes reload the whole extension
  (WXT's quick MV3 reload left Firefox running the old copy), but only after a file change: WXT also
  calls it at startup, and reloading then looped forever.
- On Windows, stopping `npm run dev` can leave WXT's node process running, and several servers then
  overwrite each other's builds (see `CLAUDE.md` Commands).
- `npm run lint:addon` reports 2 expected `UNSAFE_VAR_ASSIGNMENT` warnings, both inside ReactDOM
  (`dangerouslySetInnerHTML` and `<script>` creation, neither of which we use).

## Known limits
- AV1 clips that start between keyframes still have hidden frames, which VLC shows in a flash, and so do 1440p and
  4K ones on a PC that's too slow to encode the start in 45 s. YouTube rarely uses AV1 for them.
- An exact copy above 1080p is VP9 in an MP4 (or AV1), which iPhones and some other devices may not play.
- Copying holds the clip in memory, up to 1.5 GB of loaded data; above that the clip is recorded.
- Copying loads another YouTube page, which can show an ad of its own that has to be sat through or skipped.
- In one test session (Firefox, 2026-12-30) the capture script never ran in the frames, so clips were recorded
  until the page was reloaded. Not reproduced since, and the cause isn't known.
- A recording takes as long as the clip.
- During a conversion (Firefox's, or Chrome's fallback, which runs in the YouTube tab itself), the
  WebM (~190 MB per minute, up to about 500 MB, then ~95 MB per minute at 1080p60 for clips over 5
  minutes) and the MP4 (~50 MB per minute at 1080p30, ~95 at 1080p60) are both in memory, so very long
  clips can run out of memory.
- Changing the quality by hand during a save stops it.
- The preview loads a second YouTube page: more data and memory, possibly its own ad, and it may count in
  the watch history (not checked).
- Upscaling can't add detail, and takes time, most of all to 4K.
- Firefox's MP4s of recordings carry Opus audio (Firefox has no AAC encoder), which older iPhones may not play.
- On Shorts, the Clip button also shows on ad Shorts (not detected yet). If the Shorts player marks
  an ad with `ad-showing`, the panel hides as on watch pages.
- On Chrome PCs with a failing H.264 encoder, a save loses about 2.5s before restarting in WebM,
  and then needs a software conversion step.

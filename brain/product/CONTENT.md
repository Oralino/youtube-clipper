# CONTENT.md
Source of truth for what the extension says. Update this file first, then mirror it into
`lib/strings.ts`.

Rules: Claude drafts copy from the agreed features and the owner reviews it. Never invent features,
metrics or results. Only link public repos. **TODO (owner)** items need the owner's input.
**Status:** Approved by the owner to build with (2026-09-24); the owner may still change any text.
The 1.1.2 panel (trim bar, preview, quality, upscale) follows the mockup the owner approved on 2026-12-30.

## About
- **Display name:** Clipper for YouTube (owner decision, 2026-09-24; Mozilla's naming policy prefers
  the "… for YouTube" pattern over names starting with "YouTube").
- **One-liner:** Clip part of a YouTube video and save it as an MP4 to share.
- **Tone:** short, plain and native to YouTube. Labels are verbs, with no exclamation marks or emoji.
- **Personal info shown:** none.

## UI copy

### Clip button (player controls and Shorts action bar)
| Element | Text |
|---|---|
| Button tooltip / accessible name | Clip |
| Shorts action-bar button: visible label and accessible name | Clip |

### Clip panel
| Element | Text |
|---|---|
| Heading | Create clip |
| Clip-length readout, screen-reader prefix (hidden, read before the time) | Clip length |
| Start field label | Start |
| End field label | End |
| Use-current-time buttons (icon only: tooltip and accessible name) | Use current time for start / Use current time for end |
| Trim bar handles, accessible names | Clip start / Clip end |
| Preview pane: while loading / play button accessible names / frame title | Loading preview… / Play preview, Pause preview / Clip preview |
| Preview position slider, accessible name | Preview position |
| Preview volume: button accessible names / slider accessible name | Mute preview, Unmute preview / Preview volume |
| Quality row, and its value until one is picked | Quality / Same as player ({label}), e.g. Same as player (1080p60) |
| Quality page note | The clip is saved at this quality, whatever the video you're watching plays at. |
| Upscale row, and its values | Upscale / Off, or To {size}, e.g. To 1440p |
| Upscale page note | Enlarges and sharpens the clip. It can't add detail the video doesn't have, so a higher Quality is better when there is one. |
| File name row, and its value while empty | File name / Automatic |
| File name page note | Leave it empty to use the video's title and the clip's times. |
| Back button accessible name (Quality, Upscale and File name pages) | Back |
| File name placeholder | {video title} ({start}-{end}), e.g. Me at the zoo (0.05-0.12); just {video title} until the range is valid |
| Error: unreadable time | Enter a time like 1:23. |
| Error: end before start | End must be after start. |
| Error: time outside video | Time is outside the video. |
| Close button accessible name | Close |

### Save video
| Element | Text |
|---|---|
| Button | Save video |
| Button while saving | Stop saving |
| Progress line of a recording | Saving {elapsed} / {length} |
| Progress line of a copy, from start to end (with Upscale on, until the upscaling line takes over at the same percentage) | Saving… {percent}% |
| Progress line while the player switches quality | Getting the video ready… |
| Progress line while YouTube shows an ad before a copy | Waiting for an ad to end… |
| Note / announcement then | YouTube shows an ad first. You can skip it in the preview when YouTube allows it. / Waiting for an ad to end. You can skip it in the preview. |
| Saving note (copying) | You can keep watching. Closing this panel or changing video stops saving. |
| Saving note (recording in the panel's own player) | Recording the clip as it plays. Closing this panel or changing video stops it. |
| Saving note when the page's own video is recorded (the panel's player didn't load) | Let it play to the end. Pausing, skipping or closing this panel stops saving. |
| Save-time note (copyable, H.264 / avc1) | Saves YouTube's own quality, usually in a few seconds. |
| Save-time note (copyable, non-avc1 codec) | Saves YouTube's own quality, usually in a few seconds. Some phones can't play this quality. |
| Save-time note (recording, valid range) | Saving records the clip as it plays, so it takes {length}. |
| Save-time note (recording, no valid range yet) | Saving takes as long as the clip. |
| Save-time note with Upscale on (copyable) | Upscales YouTube's own quality. Long clips take a while, most of all to 4K. |
| Save-time note with Upscale on (recording, valid range) | Saving records the clip as it plays, so it takes {length}, plus time to upscale. |
| Converting line (Firefox, after recording) | Converting to MP4 {percent}% |
| Upscaling line (after copying or recording; replaces the converting line) | Upscaling to {size} {percent}% |
| Upscaling note / announcement | Upscaling the clip. Closing this panel stops it. / Upscaling the clip |
| Converting note | Converting to MP4. Closing this panel stops it. |
| Saved (button label, 2s) | Saved |
| Announcement: start (copying) | Saving video. |
| Announcement: start (recording) | Saving video. This takes {length}. |
| Announcement: progress (every 30s on long clips) | Saving {elapsed} of {length} |
| Announcement: converting | Converting to MP4 |
| Announcement: saved | Video saved |
| Announcement: stopped | Saving stopped |
| Error: protected video | This video is protected and can't be saved. |
| Error: ad | An ad interrupted saving. Try again after it ends. |
| Error: paused | Saving stopped because the video was paused. |
| Error: skipped | Saving stopped because the video was skipped. |
| Error: quality not available | Couldn't switch to that quality. Pick another and try again. |
| Error: quality changed while saving | Saving stopped because the video's quality changed. |
| Error: can't record | Your browser can't record this video. |
| Error: other | Couldn't save the video. |
| Error: MP4 conversion failed (WebM saved instead) | Couldn't convert to MP4, so it was saved as WebM. |
| File name | {typed name}.mp4, or if the field is empty {video title} ({start}-{end}).mp4, times with dots, e.g. Me at the zoo (0.05-0.12).mp4 (.webm only if the MP4 conversion fails) |


## Screenshots and media
- `assets/store/1-…` to `4-…png`: 1280×800 pictures for addons.mozilla.org, also in the README (2026-12-31). The
  panel is captured in Firefox; in the second the player's buttons are enlarged. The video is by Ariel Grausbard,
  CC BY, and has to be credited in the README and the store's description. `icon-128.png` is the store icon.
- `assets/screenshots/addons-card.png`: the extension in Firefox's add-ons manager, owner's
  screenshot (2026-09-24), under Install in the README. No second panel screenshot (owner, 2026-09-25).
- The owner approves every screenshot before it goes into the README.
- Extension icon: `assets/icon/icon.svg` (48–128px) and `icon-small.svg` (16–32px), rendered to
  `public/icon/`; owner approved 2026-09-24. Spec in `DESIGN.md`.

## Store listing
Written when the extension goes to addons.mozilla.org (summary, description, screenshots), after the
final name is settled.

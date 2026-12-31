# REQUIREMENTS.md
What the extension must do, and the owner's decisions behind it. How it works is in `ARCHITECTURE.md`.

## Goal
**Clipper for YouTube** is a Firefox and Chrome extension for clipping part of a YouTube video and
saving it as an MP4 that can be watched and shared outside YouTube, including on phones. YouTube has no
one-click way to do this. Users: people who want to clip and share YouTube moments. Personal project,
solo, MIT-licensed.

## Features (1.0.0, all built)
- A **Clip** button in the YouTube player on watch pages (live streams included), and in the action
  bar beside Shorts (between Share and Remix); its icon fills in while the panel is open.
- A **clip panel** over the video (bottom-right, always dark, in every player mode and on Shorts):
  - a trim bar with a handle at each end, and Start and End typed (`83`, `1:23`, `1:02:03`) or taken
    from the current time, with inline errors;
  - **Preview**, which loops the clip in a player of its own inside the panel (1.1.2);
  - **Quality**, from what YouTube offers for the video; by default the one playing (1.1.2);
  - **Upscale**, off by default: enlarges and sharpens the clip (1.1.2);
  - an optional **File name**; empty means the automatic `<title> (<start>-<end>)`;
  - **Save video**, which downloads start→end as an MP4: an exact copy of YouTube's own data, or a real-time
    recording when that isn't possible.
- Hidden during ads; closing the panel or changing video cancels a save.

## Acceptance criteria
Checked by hand in Firefox (and Chrome for releases) on a live watch page:
- the clip button appears, and still works after moving to another video without a page reload;
- on Shorts: the button sits between Share and Remix, follows to the next Short on scroll, and the
  panel opens over the Short with its fields and buttons usable;
- default, theater and fullscreen player modes;
- Save video produces an MP4 of exactly start→end, with sound, at the selected quality and size
  (larger only with Upscale on), and the player's quality setting is back to what it was;
- Stop saving and closing the panel leave no file; YouTube keeps its sound afterwards.

## Owner decisions (2026-09-24)
- **No links.** Copying a clip link or an embed link was built and then dropped: YouTube's player can't
  stop at an end time, so links only worked with the extension installed, and embed links fail with
  YouTube's Error 153 when opened directly (browser, Discord mobile). The saved file is the only way a
  clip leaves the extension.
- **Save video, knowing the trade-offs:** it goes against YouTube's terms of service, the Chrome Web
  Store bans YouTube downloaders, and protected (DRM) videos can't be saved. A hosted clip page was
  offered and declined.
- **Always MP4, at the recording's own size and the selected quality.** On Firefox (WebM only), the
  finished recording is converted in the browser; if that fails, the WebM is saved and the panel says
  so. ffmpeg.wasm was rejected (GPL, ~31 MB, slow).
- **No toolbar popup**: the clip button and panel are enough.
- **Name** "Clipper for YouTube", in the "… for YouTube" pattern Mozilla's naming policy prefers.
- **Release:** Firefox on addons.mozilla.org, plus the Mozilla-signed `.xpi` on GitHub releases;
  Chrome from GitHub releases, loaded unpacked (not the Chrome Web Store).
- **Privacy:** no analytics, no tracking, no network calls beyond YouTube; nothing is collected or
  sent anywhere.

## Owner decisions (2026-12-30, for 1.1.2)
- **A look closer to YouTube's own menus**, half see-through; mockup in `../design/mockups/`.
- **The preview plays in the panel, separately from the page's video**, knowing it loads a second YouTube
  page (more data, possibly an ad or a history entry).
- **The preview is always on**, not a switch.
- **The preview has its own mute button and volume slider**, which never change the page's video or the
  saved clip.
- **Saving doesn't touch the page's video:** it plays on, and pausing or skipping it doesn't stop the save.
- **Resolution picker and a sharpening upscaler.** AI upscaling was not chosen: much slower, a far bigger
  extension, and it may invent detail. This changes "at the recording's own size" above: that is
  still the default.

- **Saving should lose no quality, and stay MP4** so it can be shared on Discord: YouTube's data is copied
  instead of recorded, up to 4K. 1440p and 4K play on fewer devices, and the panel says so. Recording stays
  as the fallback, but an ad must not cause it: the save waits, and the ad can be skipped in the preview. This replaces "at the recording's own size" for copies.

## Owner decisions (2026-12-31)
- **Opening the panel doesn't pause the page's video,** and the preview starts paused.
- **A clip starts exactly where the user chose, without a glitch in any player.** A lossless copy alone can't
  do that: it needs hidden frames, which VLC shows in a flash. So the first 0 to 5 seconds, up to
  YouTube's next keyframe, are encoded again and the rest stays an exact copy. Starting earlier was rejected.

## Out of scope
Clip links and embed links; re-hosting on Streamable or Medal (neither has an upload API: Streamable's
is read-only, Medal's only records local gameplay); a backend, accounts or a hosted player page; a
toolbar popup.

- **Releases while AMO review is pending (2026-09-25):** keep shipping new versions to GitHub and
  addons.mozilla.org without waiting for the earlier version's approval.
- **Shorts and live streams (2026-09-25):** live streams keep the watch-page button as it is; Shorts
  get the button in their action bar, between Share and Remix.

## Open decisions
None.

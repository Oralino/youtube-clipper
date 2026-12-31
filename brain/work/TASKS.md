# TASKS.md
Development tracker. Owner-only items are marked **(owner)**. Detailed history is in git.

## Current
- [ ] 1.1.2: quality fix, resolution picker, new panel, separate preview, upscaler. Built and
      tested on YouTube in Firefox (signed in, uBlock Origin on); left: **(owner)** a look, then the release
- [ ] Exact copies instead of recordings, up to 4K. Tested on YouTube in Firefox
      (signed in) and Chrome; left: **(owner)** try 1080p, 1440p and 4K clips in Discord and on a phone
- [ ] **(owner)** Upload 1.1.2 to addons.mozilla.org with the pictures and icon in `assets/store/`; 1.1.1 is
      live there, and has the quality bug

## Next
None planned.

## Launch (live on addons.mozilla.org)
- [x] The addons.mozilla.org link in `README.md`
- [ ] **(owner)** Once Mozilla approves the add-on, download the signed `.xpi` from the developer hub
      and attach it to the GitHub release as `clipper-for-youtube-<version>.xpi` (I can upload it), then
      remove the unsigned test build from the release and README
- [ ] Verify an installed (non-temporary) build: Save video produces a working file

## Bugs
None open.

## Done (milestones)
- [x] YouTube's header (theater mode) and pop-ups no longer cover the preview; found while taking the store
      pictures (2026-12-31). Not released yet
- [x] Store pictures and an updated README (2026-12-31)
- [x] A slider under the preview to go through the clip (owner request, 2026-12-31). Not released yet
- [x] Opening the panel no longer pauses the page's video, and the preview starts paused (owner request,
      2026-12-31). Not released yet
- [x] The bar sat full at "Finishing the clip…" (reported by the owner, 2026-12-31, from 1440p up): now one
      percentage for the whole save, and Firefox encodes the start almost three times as fast. Not released yet
- [x] Upscaling starts from the copied clip instead of a real-time recording, with the sound copied (owner
      request, 2026-12-31). Checked on YouTube in both browsers: 15 s of 1080p to 4K took 6 to 9 s in Chrome and
      18 to 21 s in Firefox, with exact length and colours. Not released yet
- [x] A clean start for 1440p and 4K clips, as up to 1080p (owner request, 2026-12-31): no late frames in VLC, 6
      before; everything after the start is still identical to YouTube's data. Not released yet
- [x] Upscaled clips had too much contrast in Chrome (up to 30 fps) and a slight tint in Firefox; found while
      testing the above (2026-12-31). Recordings too. Not released yet
- [x] Clips glitched at the start in VLC (reported by the owner, 2026-12-31): copies carried up to 5 seconds of
      hidden frames. Now the clip starts with a keyframe of its own (up to 1080p). Not released yet
- [x] Exact copies fell back to recording when YouTube showed an ad, at the end of a video, on slow connections
      with 4K, and when YouTube reloaded the player; all copy now (owner request, 2026-12-30; last batch on
      YouTube: 14 of 14, 6 with ads). Not released yet
- [x] Recordings could wait forever and the preview stopped looping after YouTube reloaded the preview's page,
      seen in a covered Firefox window; found while testing exact copies, also in the earlier 1.1.2 build
      (2026-12-30). Not released yet
- [x] Conversions over 30 seconds failed in Firefox and saved a WebM (reported by the owner with a 30s
      clip upscaled to 2160p, 2026-12-30): Firefox closed the background page. Not released yet
- [x] Firefox clips turned blocky after a busy scene (reported by the owner, 2026-12-30): the MP4 encoder
      had spent its data. Checked with the same video: 0.2 Mbps in the bad seconds before, clean now.
      Not released yet
- [x] Pausing the video stopped a save (reported by the owner, 2026-12-30): saves now record the panel's
      own player instead of the page's video. Not released yet
- [x] A clip saved while the window was covered or minimised ran up to a second too long, and could fail
      to start; found in the signed-in test (2026-12-30). Not released yet
- [x] A save hung when the video's quality changed: YouTube reloads the video then. The quality is now
      held during a save, and a change by hand stops it with a message (2026-12-30). Not released yet
- [x] Stopping a save and starting another right away could break the new one: the old save woke up and
      acted on it. Found in code review and reproduced in 1.1.1 in both browsers; each save now only
      ends itself, and a recorder that won't start fails the save instead of leaving it on "Saving"
      (2026-12-30). Not released yet
- [x] Clips lost quality (reported by the owner, 2026-12-30). Firefox reports no frame rate, so 60 fps
      videos were saved at half the intended bitrate, and encoding twice (WebM, then MP4) at that rate
      added to it. A clip that started in low quality on "Auto" also stayed at that size in Firefox,
      and came out corrupted in Chrome. Checked with the built extension against a 1080p60 reference:
      Firefox 30.2 → 37.6 dB PSNR. Not released yet
- [x] 1.1.1: save-time note under Save video; GitHub release (2026-09-25)
- [x] Save-time note under Save video: saving plays the clip, so it takes the clip's length
      (owner request and approval, 2026-09-25)
- [x] 1.1.0: YouTube Shorts and the accessibility pass; GitHub release with the Chrome zip and the
      unsigned Firefox test build (2026-09-25)
- [x] Owner checks: a saved MP4 plays on a phone and in Discord; Stop saving leaves no file and
      YouTube keeps its sound. The idle README screenshot is enough (2026-09-25)
- [x] YouTube Shorts: Clip button in the action bar between Share and Remix, panel over the Short;
      live streams keep the player button; design approved and checked by the owner in the dev
      Firefox (2026-09-25)
- [x] Accessibility pass: contrast, focus order, keyboard and reduced motion checked against
      `DESIGN.md`; Preview is a plain button (no `aria-pressed`), forced-colours styles, field errors
      announced, clip length named for screen readers; checked by the owner in the dev Firefox
      (2026-09-25)
- [x] 1.0.1: Chrome falls back to WebM + software MP4 conversion when its hardware H.264 encoder
      fails (reported by a friend on Chrome 154; confirmed fixed) (2026-09-24)
- [x] 1.0.0: public repo and GitHub release (Chrome zip, unsigned Firefox test build); submitted to
      addons.mozilla.org; MIT; history audited (2026-09-24)
- [x] Name, icon, File name field, Chrome support (2026-09-24)
- [x] Save video: records at the playing quality, MP4 in both browsers (Firefox converts in the
      background page) (2026-09-24)
- [x] Clip button and in-player clip panel with preview (2026-09-24)

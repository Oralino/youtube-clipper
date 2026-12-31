<div align="center">

<img src="assets/icon/icon.svg" alt="Clipper for YouTube icon" width="96" height="96">

# Clipper for YouTube

**Clip any part of a YouTube video and save it as an MP4.**

A button in the player, a preview, and a file that's ready to share. Up to 4K, for Firefox and Chrome.

[![Firefox Add-ons](https://img.shields.io/amo/v/clipper-for-youtube?style=flat-square&label=Firefox%20Add-ons&labelColor=111111&color=3B9EFF)](https://addons.mozilla.org/en-US/firefox/addon/clipper-for-youtube/)
[![Latest release](https://img.shields.io/github/v/release/Oralino/youtube-clipper?style=flat-square&label=release&labelColor=111111&color=3B9EFF)](https://github.com/Oralino/youtube-clipper/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Oralino/youtube-clipper/ci.yml?branch=main&style=flat-square&label=CI&labelColor=111111)](https://github.com/Oralino/youtube-clipper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3B9EFF?style=flat-square&labelColor=111111)](LICENSE)

### [Add to Firefox](https://addons.mozilla.org/en-US/firefox/addon/clipper-for-youtube/) &nbsp;·&nbsp; [Download for Chrome](https://github.com/Oralino/youtube-clipper/releases/latest)

[Features](#features) &nbsp;|&nbsp; [Install](#install) &nbsp;|&nbsp; [How to use it](#how-to-use-it) &nbsp;|&nbsp; [Build from source](#build-from-source)

<br>

<img src="assets/store/1-create-clip.png" alt="The Create clip panel: a preview of the clip, a bar and fields for its start and end, Quality, Upscale and File name, and Save video" width="100%">

</div>

<br>

## Why Clipper

- **Fast.** A clip is copied from YouTube's own data instead of being recorded while it plays, so saving usually takes seconds.
- **Sharp.** You get the quality YouTube has, up to 4K.
- **Exact.** A clip starts and ends at the times you pick.
- **Out of your way.** The video you're watching plays on while you preview and save.
- **Private.** No account, no server and no tracking. Everything happens in your browser.

## Features

### One button in the player

**Clip** sits with YouTube's own player controls, and next to Share on Shorts. Click it and the panel opens over the video.

<img src="assets/store/2-clip-button.png" alt="The Clip button, circled, in YouTube's player controls" width="100%">

### Pick the quality

Save at the quality you're watching or choose another, whatever the video plays at.

<img src="assets/store/3-quality.png" alt="The Quality page, with every size the video has, from 2160p60 to 144p" width="100%">

### Upscale and sharpen

Enlarge a clip to as much as 4K on your own graphics card. It makes edges crisper, but can't add detail the video doesn't have.

<img src="assets/store/4-upscale.png" alt="A clip being upscaled to 2160p, with its progress" width="100%">

### And the rest

| | |
|---|---|
| **Trim bar** | Drag the start and end, type them, or take the current time of the video |
| **Preview** | Its own player, with a position slider and volume |
| **MP4** | Ready to share, named after the video and the clip's times, or your own name |
| **Progress** | One percentage from start to finish, and a button to stop |
| **Keyboard** | Everything works without a mouse |

## Install

### Firefox

Get it from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/clipper-for-youtube/) and click **Add to Firefox**. It updates by itself.

### Chrome

The Chrome Web Store doesn't allow extensions that save YouTube videos, so you add it yourself:

1. Download `youtube-clipper-<version>-chrome.zip` from the [latest release](https://github.com/Oralino/youtube-clipper/releases/latest) and unzip it into a folder you'll keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

To update, replace the folder's contents with the new release and click the reload arrow on the extension's card.

**Status:** `v1.1.2`. See the [releases](https://github.com/Oralino/youtube-clipper/releases) for what's new. <!-- x-release-please-version -->

## How to use it

1. Open a video or a Short on youtube.com and click **Clip**.
2. Set the start and end, and check the preview.
3. Click **Save video**.

**Good to know**

- Some phones can't play 1440p and 4K clips. 1080p plays almost everywhere.
- If YouTube shows an ad first, saving waits for it. You can skip it in the preview when YouTube allows it.
- If a clip can't be copied, it's recorded as it plays, which takes as long as the clip.
- Protected videos, such as some films and music, can't be saved.

Only save videos you have the right to use.

## Build from source

Clipper is built with [WXT](https://wxt.dev), TypeScript and React, and makes its MP4s with [Mediabunny](https://mediabunny.dev). You need [Node.js](https://nodejs.org) 24.

```
npm install
npm run dev            # Firefox with the extension and hot reload (dev:chrome for Chrome)
npm run build          # into .output/ (build:chrome for Chrome)
```

<details>
<summary><b>Checks</b></summary>

<br>

CI runs these on every pull request.

```
npm run check          # types, lint, format, tests, the Firefox build and Mozilla's linter
npm run build:chrome
```

</details>

<details>
<summary><b>Releases</b></summary>

<br>

Every merge to `main` with a `fix:` or `feat:` commit updates one open pull request, "chore: release X.Y.Z", with the next version number and the changelog. Merging it tags the version, builds the Chrome and Firefox zips and publishes the GitHub release. The version for Firefox Add-ons is uploaded by hand.

</details>

How it works inside: [ARCHITECTURE.md](brain/engineering/ARCHITECTURE.md). What is planned: [TASKS.md](brain/work/TASKS.md).

## License

[MIT](LICENSE). Clipper isn't made or endorsed by YouTube or Google.

[Mediabunny](https://github.com/Vanilagy/mediabunny) by Vanilagy is included unmodified under the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/); its source is in that repository. The pictures show [True 4K HDR: Paint That Pours Itself, Shot in Macro](https://www.youtube.com/watch?v=ZGWZAU4VAFs) by Ariel Grausbard, under the [Creative Commons Attribution licence](https://creativecommons.org/licenses/by/3.0/).

# Clipper for YouTube
A Firefox extension that lets you clip part of a YouTube video and save it as an MP4 to share.

> **Status:** version 1.1.2 works in Firefox and Chrome. <!-- x-release-please-version -->
> Get it from [addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/clipper-for-youtube/), or see [Install](#install).

<img src="assets/store/1-create-clip.png" alt="The Create clip panel: a preview of the clip, a bar and fields for its start and end, Quality, Upscale and File name, and Save video" width="720">

## Features
- A **Clip** button in the YouTube player, and beside Shorts next to Share.
- Set a start and end time, typed or taken from the current playback position.
- Preview the clip in the panel and go through it with a slider, while the video you're watching plays on.
- Save the clip as an MP4 at the quality you pick, up to 4K, to share anywhere. It's copied from YouTube's
  own data, so it usually takes seconds and keeps YouTube's quality.
- Optionally upscale and sharpen it, to at most 4K.

<img src="assets/store/3-quality.png" alt="The Quality page, with every size the video has, from 2160p60 to 144p" width="410"> <img src="assets/store/4-upscale.png" alt="A clip being upscaled to 2160p, with its progress" width="410">

No accounts and no servers: everything happens in your browser.

## Install

<img src="assets/screenshots/addons-card.png" alt="Clipper for YouTube in Firefox's add-ons manager: the icon, the name and the description Clip part of a YouTube video and save it as an MP4, switched on" width="414">

### Firefox
- **From [addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/clipper-for-youtube/)**: click
  **Add to Firefox**. It updates automatically.
- **Unsigned test build**, to try a version the store doesn't have yet: `youtube-clipper-<version>-firefox-unsigned.zip`
  from the [latest release](../../releases/latest).

  **Any Firefox, temporarily:** open `about:debugging` → **This Firefox** → **Load Temporary Add-on**
  and pick the zip. It's removed when Firefox restarts.

  **Permanently, in Firefox Developer Edition, Nightly or ESR** (regular Firefox doesn't allow
  unsigned add-ons):

  1. Open `about:config`, accept the warning, search for `xpinstall.signatures.required` and
     double-click it so it shows `false`.
  2. Rename the downloaded `.zip` so it ends in `.xpi` (it's the same file; Firefox's install dialog
     only lists `.xpi` files). If Windows hides extensions, turn on **View → Show → File name
     extensions** in File Explorer.
  3. Open `about:addons`, click the gear icon (⚙) → **Install Add-on From File…**, pick the `.xpi` and
     click **Add**.

  It stays installed after restarts. Installing the version from the store replaces this one (same
  extension ID), and you can then set `xpinstall.signatures.required` back to `true`.

### Chrome
The Chrome Web Store doesn't allow extensions that save YouTube videos, so on Chrome you install it
yourself from GitHub:

1. Download `youtube-clipper-<version>-chrome.zip` from the
   [latest release](../../releases/latest).
2. Unzip it into a folder you'll keep. Chrome loads the extension from that folder, so don't delete it.
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder.

The clip button then appears on YouTube videos. Chrome doesn't update extensions installed this way.
To update, download the new release, replace the folder's contents, and click the reload arrow on the
extension's card in `chrome://extensions`.

## Run from source
Requirements: [Node.js](https://nodejs.org) 24 and Firefox.

```bash
npm install
npm run dev
```

`npm run dev` opens Firefox with the extension loaded and reloads it on every change.

## Build
```bash
npm run build
```

The build goes to `.output/`. To try it in your normal Firefox, open `about:debugging` →
**This Firefox** → **Load Temporary Add-on**, and pick the `manifest.json` in the build folder.

## Usage
1. Open a video or a Short on youtube.com.
2. Click **Clip**: in the player controls on a video, or in the buttons beside a Short (under Share).
3. Set the start and end, preview it, then **Save video** and share the MP4.

<img src="assets/store/2-clip-button.png" alt="The Clip button, circled, in YouTube's player controls" width="600">

<img width="87" height="580" alt="youtube3" src="https://github.com/user-attachments/assets/1702cba1-c55c-4e6f-b338-03223399f240" />
<img width="367" height="97" alt="youtube1" src="https://github.com/user-attachments/assets/79eb89a8-f1b3-4b99-8162-6950fda42c18" />

## Tech
[WXT](https://wxt.dev), TypeScript, React 19, plain CSS, Vitest, and
[Mediabunny](https://mediabunny.dev) for making the MP4s. Manifest V3 for Firefox.

## Credits
- [Mediabunny](https://github.com/Vanilagy/mediabunny) by Vanilagy, used unmodified under the
  [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/). Its source is available from that
  repository and from npm.

- The pictures show [True 4K HDR: Paint That Pours Itself, Shot in Macro](https://www.youtube.com/watch?v=ZGWZAU4VAFs)
  by Ariel Grausbard, under the [Creative Commons Attribution licence](https://creativecommons.org/licenses/by/3.0/).

## License
[MIT](LICENSE). Mediabunny, bundled unmodified, stays under its own licence (see Credits).

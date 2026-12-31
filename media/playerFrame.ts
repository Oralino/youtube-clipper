const STYLE_ID = "clip-ext-preview-style";
// Leaves only the video of the watch page in the frame. During an ad YouTube's own controls stay, so
// "Skip" works. The page's header (in theater mode) and its pop-ups (YouTube Premium)
// would otherwise be on top of the video.
const FRAME_CSS = `
html, body { overflow: hidden !important; background: #000 !important; }
body { visibility: hidden !important; }
body > :not(ytd-app), #masthead-container, ytd-popup-container { display: none !important; }
#movie_player { visibility: visible !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; background: #000 !important; }
#movie_player:not(.ad-showing) > :not(.html5-video-container) { display: none !important; }
#movie_player .html5-video-container, #movie_player video { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; object-fit: contain !important; }
`;

/** Reduces a watch page in a frame to its player, once it's there. For PreviewPane and copyStream. */
export function showOnlyPlayer(frame: HTMLIFrameElement | null) {
  const page = frame?.contentDocument;
  if (!page?.head || page.URL === "about:blank" || page.getElementById(STYLE_ID)) return;
  const style = page.createElement("style");
  style.id = STYLE_ID;
  style.textContent = FRAME_CSS;
  page.head.append(style);
}

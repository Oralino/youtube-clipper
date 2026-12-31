import { useEffect, useRef } from "react";

const REDRAW_MS = 80;
// One canvas pixel covers this many page pixels; the browser smooths them out into a soft blur.
const BLUR_PX = 24;
// The video darkened to 55%, then the panel's own colour at 50% over it (DESIGN.md, Clip panel).
const DIM = "rgb(0 0 0 / 45%)";
const SURFACE = "rgb(15 15 15 / 50%)";

/**
 * Makes ClipPanel look half see-through by painting a blurred, dimmed copy of the video behind it. Not
 * `backdrop-filter`: with a really transparent panel, Firefox shows its "Pop out this video" button
 * through it, and that button takes the panel's clicks. An opaque canvas keeps the button away.
 */
export default function PanelBackdrop({ video }: { video: HTMLVideoElement }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = canvas.current?.getContext("2d", { alpha: false });
    if (!context) return;
    const draw = () => {
      const surface = context.canvas;
      const panel = surface.getBoundingClientRect();
      if (panel.width === 0 || document.hidden) return;
      const width = Math.ceil(panel.width / BLUR_PX);
      const height = Math.ceil(panel.height / BLUR_PX);
      if (surface.width !== width) surface.width = width;
      if (surface.height !== height) surface.height = height;
      context.fillStyle = "#000000";
      context.fillRect(0, 0, width, height);
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        const shown = video.getBoundingClientRect();
        context.imageSmoothingQuality = "high";
        context.drawImage(
          video,
          (shown.left - panel.left) / BLUR_PX,
          (shown.top - panel.top) / BLUR_PX,
          shown.width / BLUR_PX,
          shown.height / BLUR_PX,
        );
      }
      for (const layer of [DIM, SURFACE]) {
        context.fillStyle = layer;
        context.fillRect(0, 0, width, height);
      }
    };
    draw();
    const timer = setInterval(draw, REDRAW_MS);
    return () => clearInterval(timer);
  }, [video]);

  return <canvas ref={canvas} className="backdrop" aria-hidden="true" />;
}

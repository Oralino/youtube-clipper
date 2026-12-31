import { browser } from "wxt/browser";
import {
  CONVERT_PORT,
  KEEP_ALIVE,
  type ConvertRequest,
  type ConvertResponse,
} from "./conversionMessages.ts";
import type { Mp4Conversion, Mp4Video } from "./convertToMp4.ts";

const KEEP_ALIVE_MS = 10_000;

/**
 * Runs `convertToMp4` in the background page (see entrypoints/background.ts) and reports back.
 * Cancelling disconnects the port, which cancels the conversion there.
 */
export function convertInBackground(
  webm: Blob,
  video: Mp4Video,
  onProgress: (progress: number) => void,
): Mp4Conversion {
  const port = browser.runtime.connect({ name: CONVERT_PORT });
  let settled = false;
  const keepAlive = setInterval(() => port.postMessage(KEEP_ALIVE), KEEP_ALIVE_MS);

  const result = new Promise<Blob>((resolve, reject) => {
    port.onMessage.addListener((response: ConvertResponse) => {
      if (response.type === "progress") return onProgress(response.progress);
      if (response.type === "complete") return;
      settled = true;
      clearInterval(keepAlive);
      port.disconnect();
      if (response.type === "done") resolve(new Blob([response.mp4], { type: "video/mp4" }));
      else reject(new Error(response.message));
    });
    port.onDisconnect.addListener(() => {
      clearInterval(keepAlive);
      if (!settled) reject(new Error("the background page stopped before the conversion finished"));
    });
    webm
      .arrayBuffer()
      .then((buffer) => {
        const request: ConvertRequest = { type: "convert", webm: buffer, video };
        port.postMessage(request);
      })
      .catch(reject);
  });

  return {
    result,
    cancel: () => {
      settled = true;
      clearInterval(keepAlive);
      port.disconnect();
    },
  };
}

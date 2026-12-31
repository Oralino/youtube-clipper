import { browser } from "wxt/browser";
import type { CopyJob } from "../lib/streamCapture.ts";
import {
  CONVERT_PORT,
  KEEP_ALIVE,
  type ConvertResponse,
  type CopyRequest,
} from "./conversionMessages.ts";
import type { Mp4Conversion } from "./convertToMp4.ts";

const KEEP_ALIVE_MS = 10_000;

/**
 * Runs `copyToMp4` in Firefox's background page (see entrypoints/background.ts) and reports back.
 * Sends the job's Blobs as-is (structured-cloned by Firefox) and cancels on port disconnect.
 */
export function copyInBackground(job: CopyJob): Mp4Conversion {
  const port = browser.runtime.connect({ name: CONVERT_PORT });
  let settled = false;
  let rejectResult: (reason: Error) => void = () => {};
  const keepAlive = setInterval(() => port.postMessage(KEEP_ALIVE), KEEP_ALIVE_MS);

  const result = new Promise<Blob>((resolve, reject) => {
    rejectResult = reject;
    port.onMessage.addListener((response: ConvertResponse) => {
      if (response.type === "progress") return;
      settled = true;
      clearInterval(keepAlive);
      port.disconnect();
      if (response.type === "done") resolve(new Blob([response.mp4], { type: "video/mp4" }));
      else reject(new Error(response.message));
    });
    port.onDisconnect.addListener(() => {
      clearInterval(keepAlive);
      if (!settled) {
        settled = true;
        reject(new Error("the background page stopped before the copy finished"));
      }
    });
    const request: CopyRequest = { type: "copy", job };
    try {
      port.postMessage(request);
    } catch (error) {
      settled = true;
      clearInterval(keepAlive);
      port.disconnect();
      reject(error as Error);
    }
  });

  return {
    result,
    cancel: () => {
      if (settled) return;
      settled = true;
      clearInterval(keepAlive);
      port.disconnect();
      rejectResult(new Error("cancelled"));
    },
  };
}

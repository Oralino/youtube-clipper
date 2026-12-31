import { browser } from "wxt/browser";
import {
  CONVERT_PORT,
  KEEP_ALIVE,
  type BackgroundRequest,
  type ConvertResponse,
} from "../media/conversionMessages.ts";
import { convertToMp4, type Mp4Conversion } from "../media/convertToMp4.ts";
import { copyToMp4 } from "../media/copyToMp4.ts";

// Converts Firefox's WebM recordings to MP4 and runs lossless stream copies here rather than in the
// content script: conversion failed in the content script in Firefox (owner's test, 2026-09-24),
// and the background page is an ordinary extension page with the full WebCodecs API. Disconnecting
// the port cancels the active job.
export default defineBackground(() => {
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== CONVERT_PORT) return;
    let job: Mp4Conversion | null = null;
    let disconnected = false;
    const send = (response: ConvertResponse) => {
      if (!disconnected) port.postMessage(response);
    };

    port.onMessage.addListener((request: BackgroundRequest | typeof KEEP_ALIVE) => {
      if (job || request === KEEP_ALIVE) return;
      if (request.type === "copy") {
        job = copyToMp4(request.job);
      } else {
        let shown = -1;
        job = convertToMp4(
          new Blob([request.webm], { type: "video/webm" }),
          request.video,
          (progress) => {
            // One message per whole percent is plenty for the progress bar.
            const percent = Math.floor(progress * 100);
            if (percent > shown) {
              shown = percent;
              send({ type: "progress", progress });
            }
          },
        );
      }
      job.result
        .then(async (mp4) => send({ type: "done", mp4: await mp4.arrayBuffer() }))
        .catch((error: unknown) => send({ type: "error", message: String(error) }));
    });

    port.onDisconnect.addListener(() => {
      disconnected = true;
      job?.cancel();
    });
  });
});

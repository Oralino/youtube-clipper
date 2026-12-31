/** Whether YouTube is playing an ad in this video element. */
export function adShowing(video: HTMLVideoElement): boolean {
  return video.closest(".html5-video-player")?.classList.contains("ad-showing") ?? false;
}

import { chromium, type Browser } from '@playwright/test';

export const SITE = 'http://localhost:4173/';

/** Starts Chromium with a video file as its webcam. */
export function launch(webcam?: string): Promise<Browser> {
  return chromium.launch({
    // Lets machines without Playwright's own download use another Chromium.
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      ...(webcam ? [`--use-file-for-fake-video-capture=${webcam}`] : []),
    ],
  });
}

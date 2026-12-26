/** Opens the rear camera with settings that suit fast changing codes. */

export type Resolution = 'fast' | 'detail';

export type CameraError = 'denied' | 'missing' | 'busy' | 'insecure' | 'unknown';

export async function openCamera(resolution: Resolution): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraFailure('insecure');
  const [width, height, frameRate] = resolution === 'detail' ? [3840, 2160, 30] : [1920, 1080, 60];
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: frameRate },
      },
    });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CameraFailure('denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CameraFailure('missing');
    if (name === 'NotReadableError' || name === 'AbortError') throw new CameraFailure('busy');
    throw new CameraFailure('unknown');
  }
  // Not every camera has this control, and it is not in the standard typings.
  const track = stream.getVideoTracks()[0];
  const focus = (track.getCapabilities?.() as { focusMode?: string[] } | undefined)?.focusMode;
  if (focus?.includes('continuous')) {
    const constraint = { focusMode: 'continuous' } as MediaTrackConstraintSet;
    await track.applyConstraints({ advanced: [constraint] }).catch(() => {});
  }
  return stream;
}

export class CameraFailure extends Error {
  readonly reason: CameraError;

  constructor(reason: CameraError) {
    super(`Camera: ${reason}`);
    this.reason = reason;
  }
}

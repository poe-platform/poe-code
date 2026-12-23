import { decodeVideo } from "@poe-code/media-codecs";
import type { MediaBudgetTracker, MediaSample, MediaVideoFrame } from "./types.js";

/** Keep VP8 reference pictures alive only for the frames requested by the caller. */
export function* decodeVp8Samples(
  samples: readonly MediaSample[], width: number, height: number, timescale: number,
  budget?: MediaBudgetTracker, signal?: AbortSignal
): Generator<MediaVideoFrame> {
  if (!samples.length) return;
  const maxPixels = Math.ceil(width / 16) * 16 * Math.ceil(height / 16) * 16;
  function* packets() {
    for (const sample of samples) {
      signal?.throwIfAborted();
      yield sample;
    }
  }
  const byTimestamp = new Map(samples.map(sample => [sample.pts, sample]));
  for (const picture of decodeVideo("VP8", packets(), new Uint8Array(), maxPixels, budget)) {
    const sample = byTimestamp.get(picture.pts);
    if (!sample) throw new Error("VP8 decoder returned an unknown presentation timestamp");
    yield {
      width: picture.width, height: picture.height, data: picture.data,
      ...(picture.native ? { native: picture.native } : {}),
      ptsSeconds: picture.pts / timescale, durationSeconds: sample.duration / timescale,
      keyframe: sample.isKeyframe, offset: sample.offset
    };
  }
}

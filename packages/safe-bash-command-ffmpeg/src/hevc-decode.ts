import { decodeVideo } from "@poe-code/media-codecs";
import { yuv420pToRgba, type MediaBudgetTracker, type MediaTrack, type MediaVideoFrame } from "@poe-code/mp4-ast";

/** Retain decoder references until the consumer has received its requested frames. */
export function* decodeHevcSamples(
  track: MediaTrack, width: number, height: number, timescale: number,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Generator<MediaVideoFrame> {
  signal?.throwIfAborted();
  if (!track.samples.length) return;
  const extra = track.codecDescriptions[0]?.hvcC?.rawBytes;
  if (!extra) throw new Error("Missing HEVC decoder configuration");
  // HEVC allocates complete coding tree blocks before display cropping.
  const maxPixels = Math.ceil(width / 64) * 64 * Math.ceil(height / 64) * 64;
  const byTimestamp = new Map(track.samples.map(sample => [sample.pts, sample]));
  function* packets() {
    for (const sample of track.samples) {
      signal?.throwIfAborted();
      yield sample;
    }
  }
  for (const picture of decodeVideo("HEVC", packets(), extra, maxPixels, budget)) {
    const sample = byTimestamp.get(picture.pts);
    if (!sample) throw new Error("HEVC decoder returned an unknown presentation timestamp");
    const { data, native } = picture;
    // Match the command's unscaled BT.601 conversion, including x86 rounding.
    if (native && [0, 4, 12, 13].includes(native.format) && [2, 5, 6].includes(native.colorspace)) {
      const luma = picture.width * picture.height;
      const verticalShift = native.format === 0 || native.format === 12 ? 1 : 0;
      const chroma = Math.ceil(picture.width / 2) * Math.ceil(picture.height / (1 << verticalShift));
      try {
        budget.allocateMemory(data.length);
        data.set(yuv420pToRgba(native.pixels.subarray(0, luma), native.pixels.subarray(luma, luma + chroma),
          native.pixels.subarray(luma + chroma), picture.width, picture.height, 1, verticalShift, native.fullRange !== 0));
      } catch (error) {
        budget.releaseMemory(data.length + native.pixels.length);
        throw error;
      } finally { budget.releaseMemory(data.length); }
    }
    yield {
      width: picture.width, height: picture.height, data,
      ...(native ? { native } : {}),
      ptsSeconds: picture.pts / timescale, durationSeconds: sample.duration / timescale,
      keyframe: sample.isKeyframe, offset: sample.offset
    };
    signal?.throwIfAborted();
  }
}

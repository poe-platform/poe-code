import { decodeVideo } from "@poe-code/media-codecs";
import { yuv420pToRgba, type MediaBudgetTracker, type MediaTrack, type MediaVideoFrame } from "@poe-code/mp4-ast";

/** Consume AV1 packets only while the caller requests decoded pictures. */
export function* decodeAv1Samples(track: MediaTrack, budget: MediaBudgetTracker, signal?: AbortSignal): Generator<MediaVideoFrame> {
  signal?.throwIfAborted();
  if (!track.samples.length) return;
  const description = track.codecDescriptions[0];
  const width = track.width ?? description?.width ?? 64;
  const height = track.height ?? description?.height ?? 64;
  const timescale = track.timescale || 90000;
  // AV1 supports 128x128 superblocks, including padding around cropped pictures.
  const maxPixels = Math.ceil(width / 128) * 128 * Math.ceil(height / 128) * 128;
  const samples = new Map(track.samples.map(sample => [sample.pts, sample]));
  function* packets() {
    for (const sample of track.samples) {
      signal?.throwIfAborted();
      yield sample;
    }
  }
  for (const picture of decodeVideo("AV1", packets(), description?.av1C?.rawBytes ?? description?.extraData ?? new Uint8Array(), maxPixels, budget)) {
    signal?.throwIfAborted();
    const sample = samples.get(picture.pts);
    if (!sample) throw new Error("AV1 decoder returned an unknown presentation timestamp");
    const { data, native } = picture;
    // Use the command's BT.601 conversion, including native x86 rounding.
    if (native && [0, 4, 12, 13].includes(native.format) && [2, 5, 6].includes(native.colorspace)) {
      const luma = picture.width * picture.height;
      const verticalShift = native.format === 0 || native.format === 12 ? 1 : 0;
      const chroma = Math.ceil(picture.width / 2) * Math.ceil(picture.height / (1 << verticalShift));
      const before = budget.getStats().currentMemoryBytes;
      try {
        budget.allocateMemory(data.length);
        data.set(yuv420pToRgba(native.pixels.subarray(0, luma), native.pixels.subarray(luma, luma + chroma),
          native.pixels.subarray(luma + chroma), picture.width, picture.height, 1, verticalShift, native.fullRange !== 0));
      } catch (error) {
        budget.releaseMemory(budget.getStats().currentMemoryBytes - before + data.length + native.pixels.length);
        throw error;
      }
      budget.releaseMemory(data.length);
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

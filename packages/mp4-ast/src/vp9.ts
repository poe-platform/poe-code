import { BitReader } from "./binary.js";
import { decodeVideo } from "@poe-code/media-codecs";
import type { MediaBudgetTracker, MediaProbeFrame, MediaSample, MediaTrack, MediaVideoFrame } from "./types.js";

/** Decode only demanded VP9 pictures while retaining the stream's reference state. */
export function* decodeVp9Samples(
  samples: readonly MediaSample[], width: number, height: number, timescale: number,
  budget?: MediaBudgetTracker, signal?: AbortSignal
): Generator<MediaVideoFrame> {
  if (!samples.length) return;
  // VP9 allocates complete 64x64 superblocks before display cropping.
  const maxPixels = Math.ceil(width / 64) * 64 * Math.ceil(height / 64) * 64;
  const byTimestamp = new Map(samples.map(sample => [sample.pts, sample]));
  function* packets() {
    for (const sample of samples) {
      signal?.throwIfAborted();
      yield sample;
    }
  }
  for (const picture of decodeVideo("VP9", packets(), new Uint8Array(), maxPixels, budget)) {
    const sample = byTimestamp.get(picture.pts);
    if (!sample) throw new Error("VP9 decoder returned an unknown presentation timestamp");
    yield {
      width: picture.width, height: picture.height, data: picture.data,
      ...(picture.native ? { native: picture.native } : {}),
      ptsSeconds: picture.pts / timescale, durationSeconds: sample.duration / timescale,
      keyframe: sample.isKeyframe, offset: sample.offset
    };
  }
}

// VP9 uncompressed_header() starts with at most ten bits needed for picture type.
export function vp9PictureInfo(bytes: Uint8Array): Pick<MediaProbeFrame,
  "pict_type" | "key_frame" | "interlaced_frame" | "top_field_first"> | undefined {
  const bits = new BitReader(bytes);
  if (bits.bitsRemaining < 8 || bits.readBits(2) !== 2) return undefined;
  const profile = bits.readBit() | (bits.readBit() << 1);
  if (profile === 3 && (bits.readBit() !== 0 || bits.bitsRemaining < 4)) return undefined;
  // A show_existing_frame header refers to decoder state, not a new picture.
  if (bits.readBit()) return undefined;
  const keyframe = bits.readBit() === 0;
  const showFrame = bits.readBit();
  bits.readBit(); // error_resilient_mode
  if (!keyframe && !showFrame && bits.bitsRemaining < 1) return undefined;
  const intraOnly = !keyframe && !showFrame && bits.readBit() !== 0;
  return { pict_type: keyframe || intraOnly ? "I" : "P", key_frame: keyframe ? 1 : 0,
    interlaced_frame: 0, top_field_first: 0 };
}

// Keyframes carry color_config(); inter frames inherit it from the reference state.
export function vp9KeyframeInfo(bytes: Uint8Array): {
  profile: number; bitDepth: number; pixFmt: string;
} | undefined {
  if (bytes.length < 5) return undefined;
  const bits = new BitReader(bytes);
  if (bits.readBits(2) !== 2) return undefined;
  const profile = bits.readBit() | (bits.readBit() << 1);
  if (profile === 3 && bits.readBit() !== 0) return undefined;
  if (bits.readBit() !== 0 || bits.readBit() !== 0) return undefined;
  bits.readBits(2); // show_frame, error_resilient_mode
  if (bits.readBits(24) !== 0x498342) return undefined;
  const bitDepth = profile < 2 ? 8 : 10 + bits.readBit() * 2;
  const colorSpace = bits.readBits(3);
  let format = "yuv420p";
  if (colorSpace === 7) {
    if (profile !== 1 && profile !== 3) return undefined;
    if (bits.bitsRemaining < 1 || bits.readBit() !== 0) return undefined;
    format = "gbrp";
  } else {
    if (bits.bitsRemaining < 1) return undefined;
    bits.readBit(); // color_range
    if (profile === 1 || profile === 3) {
      if (bits.bitsRemaining < 3) return undefined;
      const subsamplingX = bits.readBit(), subsamplingY = bits.readBit();
      if (bits.readBit() !== 0) return undefined;
      format = subsamplingX ? subsamplingY ? "yuv420p" : "yuv422p"
        : subsamplingY ? "yuv440p" : "yuv444p";
    }
  }
  return { profile, bitDepth, pixFmt: `${format}${bitDepth === 8 ? "" : `${bitDepth}le`}` };
}

// VP9 levels by maximum luma sample rate and picture size, as used by FFmpeg.
const levels = [
  [10, 829440, 36864], [11, 2764800, 73728],
  [20, 4608000, 122880], [21, 9216000, 245760],
  [30, 20736000, 552960], [31, 36864000, 983040],
  [40, 83558400, 2228224], [41, 160432128, 2228224],
  [50, 311951360, 8912896], [51, 588251136, 8912896],
  [52, 1176502272, 8912896], [60, 1176502272, 35651584],
  [61, 2353004544, 35651584], [62, 4706009088, 35651584]
] as const;

export function vp9CodecString(track: MediaTrack): string {
  const description = track.codecDescriptions[0];
  let profile = description?.vpcC?.profile;
  let bitDepth = description?.vpcC?.bitDepth;
  if (profile === undefined || bitDepth === undefined) {
    // WebM has no vpcC; the keyframe's uncompressed header carries these fields.
    for (const sample of track.samples) {
      if (!sample.isKeyframe) continue;
      const info = vp9KeyframeInfo(sample.data);
      if (!info) continue;
      ({ profile, bitDepth } = info);
      break;
    }
  }
  if (profile === undefined || bitDepth === undefined) return "vp09";

  const pictureSize = (track.width ?? 0) * (track.height ?? 0);
  const ticks = track.samples.reduce((sum, sample) => sum + sample.duration, 0);
  const sampleRate = ticks > 0 ? Math.floor(pictureSize * track.samples.length * track.timescale / ticks) : 0;
  const level = description?.vpcC?.level ?? description?.level ??
    (pictureSize > 0 ? levels.find(([, rate, size]) => sampleRate <= rate && pictureSize <= size)?.[0] ?? 0 : 0);
  return `vp09.${[profile, level, bitDepth].map(value => String(value).padStart(2, "0")).join(".")}`;
}

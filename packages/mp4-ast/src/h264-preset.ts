import { encodeH264Preset } from "@poe-code/media-codecs";
import { rgbaToYuv420p } from "./binary.js";
import { annexBToAvcc, buildAvcC, COLOR_PRIMARIES, COLOR_TRANSFERS, H264_COLOR_SPACES, parseAvcC, parseH264Sps } from "./codecs.js";
import { MediaBudgetTracker, type MediaTrack, type MediaSample } from "./types.js";
import { resampleChroma } from "./h264-chroma.js";

/** Encode decoded video with an x264 preset before passing it to any H.264 muxer. */
export function encodeH264PresetTrack(
  track: MediaTrack, preset: string, budget = new MediaBudgetTracker(),
  forceKeyFrames?: readonly number[], maxBFrames?: number, qp?: number, bitrate?: number, zeroLatency?: boolean | string, crf?: number, pixelFormat?: string, refs?: number, level?: string
): MediaTrack {
  const frames = track.decodedVideoFrames;
  if (track.type !== "video" || !frames?.length) return track;
  const { width, height } = frames[0]!;
  const nativeFormats: Record<number, string> = { 0: "yuv420p", 4: "yuv422p", 5: "yuv444p", 62: "yuv420p10le", 64: "yuv422p10le", 68: "yuv444p10le" };
  pixelFormat ??= nativeFormats[frames[0]!.native?.format ?? -1] ?? "yuv420p";
  if (!Object.values(nativeFormats).includes(pixelFormat)) throw new Error(`Unsupported H.264 pixel format '${pixelFormat}'`);
  const horizontalShift = pixelFormat.startsWith("yuv444") ? 0 : 1;
  const verticalShift = pixelFormat.startsWith("yuv420") ? 1 : 0;
  const sampleBytes = pixelFormat.endsWith("10le") ? 2 : 1;
  const timescale = track.timescale || 90000;
  const frameDuration = Math.max(1, Math.round(frames[0]!.durationSeconds * timescale));
  const forcedTicks = forceKeyFrames?.map(time => Math.round(time * timescale / frameDuration)).sort((a, b) => a - b) ?? [];
  const durations = new Map<number, number>();
  function* pictures() {
    let nextForced = 0;
    for (const frame of frames!) {
      budget.checkCpu();
      if (frame.width !== width || frame.height !== height) throw new Error("H.264 frame dimensions changed");
      const pts = Math.round(frame.ptsSeconds * timescale);
      const keyframe = nextForced < forcedTicks.length && Math.round(pts / frameDuration) >= forcedTicks[nextForced]!;
      if (keyframe) nextForced++;
      durations.set(pts, Math.max(1, Math.round(frame.durationSeconds * timescale)));
      const native = frame.native;
      const size = width * height * sampleBytes;
      const chromaSize = size >> (horizontalShift + verticalShift);
      // Avoid a lossy YUV -> RGB -> YUV round trip, especially for QP 0.
      const retained = native && native.rgba === frame.data && native.width === width && native.height === height;
      const planes = retained && nativeFormats[native.format] === pixelFormat
        ? { y: native.pixels.subarray(0, size), u: native.pixels.subarray(size, size + chromaSize), v: native.pixels.subarray(size + chromaSize) }
        : retained && sampleBytes === 1 && [0, 4, 5].includes(native.format)
        ? resampleChroma(native, width >> horizontalShift, height >> verticalShift, budget)
        : rgbaToYuv420p(frame.data, width, height, width, height, horizontalShift, verticalShift);
      if (sampleBytes === 2 && planes.y.length !== size) {
        for (const key of ["y", "u", "v"] as const) {
          const expanded = new Uint8Array(planes[key].length * 2);
          const view = new DataView(expanded.buffer);
          for (let i = 0; i < planes[key].length; i++) view.setUint16(i * 2, planes[key][i]! * 4, true);
          planes[key] = expanded;
        }
      }
      yield { ...planes, pts, keyframe };
    }
  }
  const codec = track.codecDescriptions[0];
  const color = {
    primaries: Number(Object.entries(COLOR_PRIMARIES).find(([, name]) => name === codec?.colorPrimaries)?.[0] ?? 2),
    transfer: Number(Object.entries(COLOR_TRANSFERS).find(([, name]) => name === codec?.colorTransfer)?.[0] ?? 2),
    matrix: Number(Object.entries(H264_COLOR_SPACES).find(([, name]) => name === codec?.colorSpace)?.[0] ?? 2),
    range: codec?.colorRange === "pc" ? 2 : codec?.colorRange === "tv" ? 1 : frames[0]?.native?.fullRange === 1 ? 2 : 0,
    ...codec?.colorMetadata
  };
  const samples: MediaSample[] = [];
  const frameBytes = width * height * sampleBytes * (1 + 2 / (1 << (horizontalShift + verticalShift)));
  const workingBytes = frameBytes * Math.min(frames.length, 250) * 2 + width * height * 64 + 65536;
  budget.allocateMemory(workingBytes);
  let avcC;
  let bytes = 0;
  try {
    for (const packet of encodeH264Preset(pictures(), width, height, timescale, frameDuration, preset, maxBFrames, qp, bitrate, zeroLatency, crf, pixelFormat, refs, level, color)) {
      budget.checkCpu();
      const converted = annexBToAvcc(packet.data);
      if (converted.sps.length && converted.pps.length) avcC ??= parseAvcC(buildAvcC(converted.sps, converted.pps));
      budget.checkSamples(samples.length + 1);
      budget.allocateMemory(converted.avccData.length + 64);
      bytes += converted.avccData.length;
      budget.checkOutputBytes(bytes);
      samples.push({ data: converted.avccData, size: converted.avccData.length,
        pts: packet.pts, dts: packet.dts, cts: packet.pts - packet.dts,
        duration: durations.get(packet.pts)!, isKeyframe: packet.keyframe, sampleDescriptionIndex: 1 });
    }
  } finally { budget.releaseMemory(workingBytes); }
  if (!avcC) throw new Error("H.264 encoder omitted its configuration");
  const sps = parseH264Sps(avcC.sps[0]!);
  return { ...track, width, height, timescale, samples, decodedVideoFrames: undefined,
    editList: undefined, codecDescriptions: [{ formatFourCC: "avc1", codecName: "h264", width, height,
      profile: sps.profileName, level: sps.levelIdc, pixFmt: sps.pixFmt, avcC,
      colorRange: sps.colorRange, colorPrimaries: sps.colorPrimaries, colorTransfer: sps.colorTransfer, colorSpace: sps.colorSpace,
      colorMetadata: codec?.colorMetadata,
      sarWidth: track.codecDescriptions[0]?.sarWidth, sarHeight: track.codecDescriptions[0]?.sarHeight }] };
}

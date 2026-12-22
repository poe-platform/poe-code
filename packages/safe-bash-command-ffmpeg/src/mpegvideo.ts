import {
  buildProbeResultFromDoc, MediaBudgetTracker,
  type MediaAstPlugin, type MediaDocument, type MediaSample, type ParseMediaOptions
} from "@poe-code/mp4-ast";

export function parseMpegVideo(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  budget.checkStreams(1);
  budget.allocateMemory(512);
  const samples: MediaSample[] = [];
  const timescale = 1200000;
  let width = 0, height = 0, duration = 0;
  let start = 0, picture = false, slice = false, keyframe = false;
  const finish = (end: number) => {
    if (!picture) return;
    if (!slice) throw new Error("Truncated MPEG-1 picture");
    budget.checkSamples(samples.length + 1);
    budget.checkDuration((samples.length + 1) * duration / timescale);
    budget.allocateMemory(128);
    const pts = samples.length * duration;
    samples.push({ data: bytes.subarray(start, end), offset: start, size: end - start,
      dts: pts, pts, cts: 0, duration, isKeyframe: keyframe, sampleDescriptionIndex: 1 });
    picture = false;
    slice = false;
    start = end;
  };
  for (let offset = 0; offset + 3 < bytes.length; offset++) {
    if (offset % 4096 === 0) budget.checkCpu();
    if (bytes[offset] !== 0 || bytes[offset + 1] !== 0 || bytes[offset + 2] !== 1) continue;
    const code = bytes[offset + 3]!;
    if (code === 0xb3 || code === 0xb8 || code === 0) finish(offset);
    if (code === 0xb3) {
      if (offset + 12 > bytes.length) throw new Error("Truncated MPEG-1 sequence header");
      const nextWidth = bytes[offset + 4]! * 16 + (bytes[offset + 5]! >> 4);
      const nextHeight = (bytes[offset + 5]! & 15) * 256 + bytes[offset + 6]!;
      const nextDuration = [0, 50050, 50000, 48000, 40040, 40000, 24000, 20020, 20000][bytes[offset + 7]! & 15];
      if (!nextWidth || !nextHeight || !nextDuration || !(bytes[offset + 10]! & 32)) {
        throw new Error("Invalid MPEG-1 sequence header");
      }
      if (width && (width !== nextWidth || height !== nextHeight || duration !== nextDuration)) {
        throw new Error("Changing MPEG-1 sequence parameters is not supported");
      }
      width = nextWidth;
      height = nextHeight;
      duration = nextDuration;
    } else if (code === 0) {
      if (!width || offset + 8 > bytes.length) throw new Error("Invalid MPEG-1 picture header");
      const type = (bytes[offset + 5]! >> 3) & 7;
      if (type !== 1 && type !== 2) throw new Error("MPEG-1 stream copy currently requires I/P pictures without reordering");
      picture = true;
      keyframe = type === 1;
    } else if (code >= 1 && code <= 0xaf) {
      if (!picture || offset + 4 === bytes.length) throw new Error("Invalid MPEG-1 slice");
      slice = true;
    } else if (code === 0xb5) {
      throw new Error("MPEG-2 video extensions are not supported by the MPEG-1 reader");
    }
  }
  finish(bytes.length);
  if (!samples.length) throw new Error("No MPEG-1 pictures found");
  const total = samples.length * duration;
  return {
    containerFormat: "mpegvideo", timescale, duration: total, durationSeconds: total / timescale,
    byteLength: bytes.length, metadata: {},
    tracks: [{ id: 1, type: "video", handlerType: "vide", timescale, duration: total,
      width, height, language: "und", enabled: true,
      codecDescriptions: [{ codecName: "mpeg1video", formatFourCC: "MPG1", width, height, pixFmt: "yuv420p" }], samples }]
  };
}

export const mpegVideoAst: MediaAstPlugin = {
  id: "mpegvideo", formatName: "mpegvideo", formatLongName: "raw MPEG-1 video",
  extensions: ["m1v"], mimeTypes: ["video/mpeg"], canDemux: true, canMux: false,
  supportedVideoCodecs: ["mpeg1video"], supportedAudioCodecs: [],
  detect: bytes => bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0xb3,
  parse: parseMpegVideo,
  serialize() { throw new Error("mpegvideo is an input format"); },
  probe(bytes, options = {}) {
    return buildProbeResultFromDoc(parseMpegVideo(bytes, options), bytes.length, options.filename, options);
  }
};

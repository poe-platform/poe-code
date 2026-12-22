import {
  buildProbeResultFromDoc, image2Ast, MediaBudgetTracker,
  type MediaAstPlugin, type MediaDocument, type MediaSample, type ParseMediaOptions
} from "@poe-code/mp4-ast";
import { imagePipeFrameEnd } from "./image-pipe.js";

export function parseMjpeg(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  budget.checkStreams(1);
  budget.allocateMemory(512);
  const samples: MediaSample[] = [];
  const timescale = 1200000;
  const duration = 48000;
  for (let offset = 0; offset < bytes.length;) {
    budget.checkCpu();
    budget.checkSamples(samples.length + 1);
    budget.checkDuration((samples.length + 1) * duration / timescale);
    budget.allocateMemory(128);
    const end = imagePipeFrameEnd(bytes, offset, "mjpeg", budget);
    const pts = samples.length * duration;
    samples.push({ data: bytes.subarray(offset, end), offset, size: end - offset,
      dts: pts, pts, cts: 0, duration, isKeyframe: true, sampleDescriptionIndex: 1 });
    offset = end;
  }
  if (!samples.length) throw new Error("No MJPEG pictures found");
  // Read the stream description without decoding pixels. Transcoding decodes
  // individual samples later through ensureDecodedFrames.
  const doc = image2Ast().parse(samples[0]!.data, { ...options, budget, decodeFrames: false });
  budget.checkCpu();
  const total = samples.length * duration;
  return {
    ...doc, containerFormat: "mjpeg", timescale, duration: total,
    durationSeconds: total / timescale, byteLength: bytes.length,
    tracks: [{ ...doc.tracks[0]!, timescale, duration: total, samples }]
  };
}

export const mjpegAst: MediaAstPlugin = {
  id: "mjpeg", formatName: "mjpeg", formatLongName: "raw MJPEG video",
  extensions: ["mjpg", "mjpeg"], mimeTypes: ["video/x-motion-jpeg"], canDemux: true, canMux: false,
  supportedVideoCodecs: ["mjpeg"], supportedAudioCodecs: [],
  detect: bytes => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  parse: parseMjpeg,
  serialize() { throw new Error("mjpeg is an input format"); },
  probe(bytes, options = {}) {
    return buildProbeResultFromDoc(parseMjpeg(bytes, options), bytes.length, options.filename, options);
  }
};

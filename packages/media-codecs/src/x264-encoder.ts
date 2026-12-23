import createX264EncoderRuntime, { type X264EncoderRuntime } from "../vendor/x264-encoder.js";

export const h264Presets = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo"] as const;

let runtime: X264EncoderRuntime | undefined;

/** Encode planar YUV pictures with x264 presets, yielding Annex-B packets in decode order. */
export function* encodeH264Preset(
  frames: Iterable<{ y: Uint8Array; u: Uint8Array; v: Uint8Array; pts: number; keyframe: boolean }>,
  width: number, height: number, timescale: number, frameDuration: number, preset: string, maxBFrames = -1, qp = -1, bitrate = 0, zeroLatency: boolean | string = false, crf = 23, pixelFormat = "yuv420p", refs = -1, level?: string, color: { range?: number; primaries?: number; transfer?: number; matrix?: number } = {}
): Generator<{ data: Uint8Array; pts: number; dts: number; keyframe: boolean }> {
  if (!h264Presets.some(name => name === preset)) throw new Error(`invalid preset '${preset}'`);
  const formats = ["yuv420p", "yuv422p", "yuv444p", "yuv420p10le", "yuv422p10le", "yuv444p10le"];
  const format = formats.indexOf(pixelFormat);
  if (format < 0) throw new Error(`Unsupported H.264 pixel format '${pixelFormat}'`);
  const tune = typeof zeroLatency === "string" ? zeroLatency : zeroLatency ? "zerolatency" : "";
  if (typeof zeroLatency === "string" && (!tune || !tune.split(",").every(name => ["film", "animation", "grain", "stillimage", "psnr", "ssim", "fastdecode", "zerolatency"].includes(name)))) {
    throw new Error(`invalid tune '${tune}'`);
  }
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 4096 && value % 2 === 0)) {
    throw new Error("H.264 encoding requires even dimensions up to 4096");
  }
  if (![timescale, frameDuration].every(value => Number.isInteger(value) && value > 0 && value <= 2147483647) ||
      !Number.isInteger(maxBFrames) || maxBFrames < -1 || maxBFrames > 2147483647) throw new Error("Invalid H.264 encoder configuration");
  if (!Number.isSafeInteger(bitrate) || bitrate < 0 || bitrate > 2147483647) throw new Error("Invalid H.264 bitrate");
  if (!Number.isInteger(qp) || qp < -1 || qp > 51) throw new Error("H.264 quantizer must be between -1 and 51");
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) throw new Error("H.264 CRF must be between 0 and 51");
  if (!Number.isInteger(refs) || refs < -1 || refs > 2147483647) throw new Error("Invalid H.264 reference count");
  const numericLevel = Number(level);
  const levelIdc = level === undefined ? -1 : level === "1b" ? 9 : numericLevel < 7 ? numericLevel * 10 : numericLevel;
  if (level !== undefined && ![9, 10, 11, 12, 13, 20, 21, 22, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62].includes(levelIdc)) {
    throw new Error(`invalid H.264 level '${level}'`);
  }
  const module = runtime ??= createX264EncoderRuntime({ printErr() {}, locateFile: () => "embedded-x264-encoder" });
  let encoder = 0;
  let input = 0;
  const size = width * height;
  const bytesPerSample = format < 3 ? 1 : 2;
  const ySize = size * bytesPerSample;
  const chromaSize = ySize / [4, 2, 1][format % 3]!;
  const tuneBytes = new TextEncoder().encode(tune + "\0");
  try {
    input = module._malloc(Math.max(ySize + chromaSize * 2, 32 + tuneBytes.length));
    if (!input) throw new Error("H.264 encoder allocation failed");
    module.HEAPU8.set(new TextEncoder().encode(preset + "\0"), input);
    module.HEAPU8.set(tuneBytes, input + 32);
    encoder = module._preset_encoder_create(width, height, timescale, frameDuration, input, maxBFrames, qp, bitrate, input + 32, crf, format % 3, format < 3 ? 8 : 10, refs, levelIdc,
      color.range === 2 ? 1 : color.range === 1 ? 0 : -1, color.primaries ?? 2, color.transfer ?? 2, color.matrix ?? 2);
    if (!encoder) throw new Error("Unable to initialize H.264 preset encoder");
    let sent = 0, received = 0, previousPts = -Infinity;
    for (const frame of frames) {
      if (frame.y.length !== ySize || frame.u.length !== chromaSize || frame.v.length !== chromaSize ||
          !Number.isSafeInteger(frame.pts) || frame.pts <= previousPts) throw new Error("Invalid H.264 frame planes or timestamp");
      previousPts = frame.pts;
      module.HEAPU8.set(frame.y, input);
      module.HEAPU8.set(frame.u, input + ySize);
      module.HEAPU8.set(frame.v, input + ySize + chromaSize);
      sent++;
      const packet = receive(module._preset_encoder_frame(encoder, input, frame.pts, Number(frame.keyframe)));
      if (packet) { received++; yield packet; }
    }
    while (received < sent) {
      const packet = receive(module._preset_encoder_frame(encoder, 0, 0, 0));
      if (!packet) throw new Error("H.264 encoder did not flush every picture");
      received++;
      yield packet;
    }
  } finally {
    module._free(input);
    module._preset_encoder_free(encoder);
  }

  function receive(pointer: number) {
    if (pointer < 0) throw new Error("H.264 preset encode failed");
    if (!pointer) return undefined;
    const view = new DataView(module.HEAPU8.buffer, pointer, 28);
    const data = view.getUint32(0, true), length = view.getInt32(4, true);
    // Lossless entropy coding can expand high-entropy planes.
    if (length <= 0 || length > size * bytesPerSample * 8 + 65536) throw new Error("Invalid H.264 encoded frame size");
    return { data: module.HEAPU8.slice(data, data + length), pts: view.getFloat64(8, true),
      dts: view.getFloat64(16, true), keyframe: view.getInt32(24, true) !== 0 };
  }
}

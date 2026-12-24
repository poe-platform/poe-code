import { concatBytes, scaleVideoPicture, yuv420pToRgba, type MediaDocument, type MediaSample, type MediaVideoFrame, type MediaTrack, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { formatYuv } from "./format-yuv.js";
import { scaleFrame } from "./scale.js";

// Only unchanged direct planar decoder frames retain alignment-1 packet storage.
export const rawVideoPackets = new WeakMap<MediaVideoFrame, { pixels: Uint8Array; format: string }>();
// Packed 4:2:2 rows retain the unused second luma byte of their final pair.
const packedVideoPackets = new WeakMap<NonNullable<MediaVideoFrame["native"]>, { pixels: Uint8Array; format: string }>();

// Ordered dither for full-range 16-to-10-bit grayscale conversion.
const gray10Dither = [
  [18, 34, 30, 46, 17, 33, 29, 45],
  [50, 2, 62, 14, 49, 1, 61, 13],
  [26, 42, 22, 38, 25, 41, 21, 37],
  [58, 10, 54, 6, 57, 9, 53, 5],
  [16, 32, 28, 44, 19, 35, 31, 47],
  [48, 0, 60, 12, 51, 3, 63, 15],
  [24, 40, 20, 36, 27, 43, 23, 39],
  [56, 8, 52, 4, 59, 11, 55, 7]
];

export function parseRawVideo(bytes: Uint8Array, size: string | undefined, pixelFormat: string | undefined, fps: number, budget: MediaBudgetTracker, decode = true, decodeFrames = Infinity, colorRange?: number, benchmark?: () => () => void): MediaDocument {
  const dimensions = size?.split("x").map(Number) ?? [];
  const [width = 0, height = 0] = dimensions;
  if (dimensions.length !== 2 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error("rawvideo input requires a valid -video_size WIDTHxHEIGHT");
  }
  const rgb565 = pixelFormat === "rgb565le" || pixelFormat === "rgb565be" || pixelFormat === "bgr565le" || pixelFormat === "bgr565be";
  const gray = pixelFormat === "gray" || pixelFormat === "gray8";
  const gray10 = pixelFormat === "gray10le";
  const gray16 = gray10 || pixelFormat === "gray16be" || pixelFormat === "gray16le";
  const yuvj = pixelFormat === "yuvj444p";
  const yuvj422 = pixelFormat === "yuvj422p";
  const yuv10 = pixelFormat === "yuv420p10le";
  const yuv16 = pixelFormat === "yuv420p16le" || pixelFormat === "yuv444p10le" || pixelFormat === "yuv444p16le";
  const yuva = pixelFormat === "yuva420p" || pixelFormat === "yuva444p";
  const packed422 = pixelFormat === "yuyv422" || pixelFormat === "uyvy422";
  const semiplanar = pixelFormat === "nv12" || pixelFormat === "nv21";
  const yuv = yuvj || yuvj422 || packed422 || yuva || yuv10 || yuv16 || semiplanar || pixelFormat === "yuv420p" || pixelFormat === "yuv422p" || pixelFormat === "yuv444p";
  const gbrDepth = pixelFormat === "gbrp9le" || pixelFormat === "gbrp9be" ? 9
    : pixelFormat === "gbrp10le" || pixelFormat === "gbrp10be" ? 10
    : pixelFormat === "gbrp12le" || pixelFormat === "gbrp12be" ? 12
    : pixelFormat === "gbrp14le" || pixelFormat === "gbrp14be" ? 14
    : pixelFormat === "gbrp16le" || pixelFormat === "gbrp16be" ? 16 : 0;
  const rgb16Format = gbrDepth ? 35 : pixelFormat === "rgb48be" ? 34 : pixelFormat === "rgb48le" ? 35
    : pixelFormat === "rgba64be" ? 104 : pixelFormat === "rgba64le" ? 105 : undefined;
  const rgb16 = rgb16Format !== undefined;
  // AVPixelFormat IDs from the bundled FFmpeg; float gray uses limited-range luma.
  const floatFormat = pixelFormat === "grayf32le" ? 183 : pixelFormat === "gbrpf32le" ? 175
    : pixelFormat === "gbrapf32le" ? 177 : undefined;
  const fullRange = colorRange === 2 || colorRange !== 1 &&
    (yuvj || yuvj422 || rgb16 || gray16 || gray || pixelFormat === "gbrp" || floatFormat === 175 || floatFormat === 177);
  if (floatFormat === undefined && !rgb16 && !rgb565 && !gray && pixelFormat !== "gbrp" && pixelFormat !== "gbrap" && pixelFormat !== "bgra" && pixelFormat !== "bgr24" && pixelFormat !== "rgb24" && pixelFormat !== "rgba" && !gray16 && !yuv && pixelFormat !== "ya8") throw new Error(`Unsupported rawvideo input pixel format '${pixelFormat ?? "yuv420p"}'`);
  const ySize = width * height;
  const chromaSize = yuvj || (yuv16 && pixelFormat !== "yuv420p16le") || pixelFormat === "yuv444p" || pixelFormat === "yuva444p" ? ySize : Math.ceil(width / 2) * (pixelFormat === "yuv422p" || yuvj422 || packed422 ? height : Math.ceil(height / 2));
  const frameBytes = floatFormat !== undefined ? ySize * (floatFormat === 183 ? 4 : floatFormat === 175 ? 12 : 16) : packed422 ? chromaSize * 4 : rgb16 ? ySize * (rgb16Format === 104 || rgb16Format === 105 ? 8 : 6) : pixelFormat === "bgra" || pixelFormat === "rgba" || pixelFormat === "gbrap" ? ySize * 4 : yuv ? (ySize * (yuva ? 2 : 1) + chromaSize * 2) * (yuv10 || yuv16 ? 2 : 1) : ySize * (gray ? 1 : gray16 || rgb565 || pixelFormat === "ya8" ? 2 : 3);
  if (!Number.isSafeInteger(frameBytes)) throw new Error("Invalid rawvideo frame size");
  const count = Math.ceil(bytes.length / frameBytes);
  budget.checkSamples(count);
  const timescale = fps;
  const samples: MediaSample[] = [];
  const frames: MediaVideoFrame[] = [];
  for (let index = 0; index < count; index++) {
    budget.checkCpu();
    let data = bytes.subarray(index * frameBytes, (index + 1) * frameBytes);
    samples.push({ data, offset: index * frameBytes, size: data.length, dts: index, pts: index, cts: 0,
      duration: 1, isKeyframe: true, sampleDescriptionIndex: 1 });
    // Stream copy retains the final short packet; decoding only emits complete frames.
    if (!decode || index >= decodeFrames || data.length !== frameBytes) continue;
    const finishBenchmark = benchmark?.();
    budget.recordFrame(width, height);
    budget.allocateMemory(width * height * 4);
    if (semiplanar) {
      budget.allocateMemory(frameBytes);
      const planar = new Uint8Array(frameBytes);
      planar.set(data.subarray(0, ySize));
      const uOffset = pixelFormat === "nv21" ? 1 : 0;
      for (let chroma = 0; chroma < chromaSize; chroma++) {
        if (chroma % 4096 === 0) budget.checkCpu();
        planar[ySize + chroma] = data[ySize + chroma * 2 + uOffset]!;
        planar[ySize + chromaSize + chroma] = data[ySize + chroma * 2 + 1 - uOffset]!;
      }
      data = planar;
    }
    if (packed422) {
      const planarSize = ySize + chromaSize * 2;
      budget.allocateMemory(planarSize);
      const planar = new Uint8Array(planarSize);
      const chromaWidth = Math.ceil(width / 2);
      const yOffset = pixelFormat === "yuyv422" ? 0 : 1;
      for (let chroma = 0; chroma < chromaSize; chroma++) {
        if (chroma % 4096 === 0) budget.checkCpu();
        const x = chroma % chromaWidth * 2;
        const pixel = Math.floor(chroma / chromaWidth) * width + x;
        const packed = chroma * 4;
        planar[pixel] = data[packed + yOffset]!;
        // Odd-width rows still store a full pair; the second luma sample is padding.
        if (x + 1 < width) planar[pixel + 1] = data[packed + yOffset + 2]!;
        planar[ySize + chroma] = data[packed + 1 - yOffset]!;
        planar[ySize + chromaSize + chroma] = data[packed + 3 - yOffset]!;
      }
      data = planar;
    }
    if (gbrDepth) {
      budget.allocateMemory(frameBytes);
      const input = new DataView(data.buffer, data.byteOffset, data.byteLength);
      data = new Uint8Array(frameBytes);
      const output = new DataView(data.buffer);
      for (let pixel = 0; pixel < ySize; pixel++) {
        budget.checkCpu();
        for (let channel = 0; channel < 3; channel++) {
          const value = input.getUint16(((channel + 2) % 3 * ySize + pixel) * 2, pixelFormat!.endsWith("le"));
          // FFmpeg 7 swscale expands planar RGB words by repeating their high bits.
          output.setUint16((pixel * 3 + channel) * 2,
            (value << (16 - gbrDepth)) | (value >> ((gbrDepth - 8) * 2)), true);
        }
      }
      // The scaler copies the input and RGBA output into padded WASM buffers.
      budget.allocateMemory(frameBytes + ySize * 4 + 128);
    }
    if (gray10) {
      budget.allocateMemory(frameBytes);
      const input = new DataView(data.buffer, data.byteOffset, data.byteLength);
      data = new Uint8Array(frameBytes);
      const output = new DataView(data.buffer);
      for (let pixel = 0; pixel < ySize; pixel++) {
        if (pixel % 4096 === 0) budget.checkCpu();
        const value = input.getUint16(pixel * 2, true);
        // Expand full-range 10-bit samples into the existing 16-bit gray representation.
        output.setUint16(pixel * 2, (value << 6) | (value >> 4), true);
      }
    }
    // Full-resolution YUV chroma uses swscale rounding; even-width YUVA420 uses the unscaled conversion.
    const rgba = yuvj || pixelFormat === "yuv444p" || floatFormat !== undefined || rgb16 || yuv10 || yuv16 || (yuva && (pixelFormat === "yuva444p" || width % 2 !== 0))
      ? scaleVideoPicture({ data, width, height, native: { rgba: data, pixels: data, width, height,
        format: yuvj ? 14 : pixelFormat === "yuv444p" ? 5 : floatFormat ?? (yuva ? (pixelFormat === "yuva444p" ? 79 : 33) : rgb16Format ?? (yuv10 ? 62 : pixelFormat === "yuv444p10le" ? 68 : pixelFormat === "yuv420p16le" ? 45 : 49)), colorspace: 5, fullRange: fullRange ? 1 : 0 } }, width, height)!
      : yuv
      ? yuv420pToRgba(data.subarray(0, ySize), data.subarray(ySize, ySize + chromaSize), data.subarray(ySize + chromaSize, ySize + chromaSize * 2), width, height,
        1, (yuva || pixelFormat === "yuv420p" || semiplanar) ? 1 : 0, fullRange)
      : pixelFormat === "rgba" ? new Uint8Array(data) : new Uint8Array(width * height * 4);
    if (gbrDepth) budget.releaseMemory(frameBytes + ySize * 4 + 128);
    if (yuva) {
      for (let pixel = 0; pixel < ySize; pixel++) {
        if (pixel % 4096 === 0) budget.checkCpu();
        rgba[pixel * 4 + 3] = data[ySize + chromaSize * 2 + pixel]!;
      }
    }
    const view = gray16 || rgb565 ? new DataView(data.buffer, data.byteOffset, data.byteLength) : undefined;
    for (let pixel = 0; floatFormat === undefined && !rgb16 && !yuv && pixelFormat !== "rgba" && pixel < width * height; pixel++) {
      if (pixel % 4096 === 0) budget.checkCpu();
      if (rgb565) {
        const word = view!.getUint16(pixel * 2, pixelFormat!.endsWith("le"));
        const blueFirst = pixelFormat!.startsWith("bgr");
        const red = blueFirst ? word & 31 : word >> 11;
        const green = (word >> 5) & 63;
        const blue = blueFirst ? word >> 11 : word & 31;
        rgba[pixel * 4] = (red << 3) | (red >> 2);
        rgba[pixel * 4 + 1] = (green << 2) | (green >> 4);
        rgba[pixel * 4 + 2] = (blue << 3) | (blue >> 2);
        rgba[pixel * 4 + 3] = 255;
        continue;
      }
      if (pixelFormat === "gbrp" || pixelFormat === "gbrap") {
        rgba[pixel * 4] = data[ySize * 2 + pixel]!;
        rgba[pixel * 4 + 1] = data[pixel]!;
        rgba[pixel * 4 + 2] = data[ySize + pixel]!;
        rgba[pixel * 4 + 3] = pixelFormat === "gbrap" ? data[ySize * 3 + pixel]! : 255;
        continue;
      }
      if (pixelFormat === "bgra" || pixelFormat === "bgr24") {
        const stride = pixelFormat === "bgra" ? 4 : 3;
        rgba[pixel * 4] = data[pixel * stride + 2]!;
        rgba[pixel * 4 + 1] = data[pixel * stride + 1]!;
        rgba[pixel * 4 + 2] = data[pixel * stride]!;
        rgba[pixel * 4 + 3] = pixelFormat === "bgra" ? data[pixel * stride + 3]! : 255;
        continue;
      }
      if (view) {
        const value = Math.min(255, (view.getUint16(pixel * 2, gray10 || pixelFormat === "gray16le") + 128) >> 8);
        rgba.fill(value, pixel * 4, pixel * 4 + 3);
      } else if (gray || pixelFormat === "ya8") rgba.fill(data[pixel * (gray ? 1 : 2)]!, pixel * 4, pixel * 4 + 3);
      else rgba.set(data.subarray(pixel * 3, pixel * 3 + 3), pixel * 4);
      rgba[pixel * 4 + 3] = pixelFormat === "ya8" ? data[pixel * 2 + 1]! : 255;
    }
    const frame: MediaVideoFrame = { width, height, data: rgba, offset: index * frameBytes,
      ...(floatFormat !== undefined || rgb16 || yuv || gray16 || gray || pixelFormat === "gbrp" || pixelFormat === "gbrap" ? { native: { rgba, pixels: data, width, height,
        format: pixelFormat === "gbrp" ? 71 : pixelFormat === "gbrap" ? 111 : floatFormat ?? (yuva ? (pixelFormat === "yuva444p" ? 79 : 33) : yuv10 ? 62 : yuv16 ? (pixelFormat === "yuv444p10le" ? 68 : pixelFormat === "yuv420p16le" ? 45 : 49) : rgb16Format ?? (gray ? 8 : gray16 ? (gray10 || pixelFormat === "gray16le" ? 30 : 29) : yuvj ? 14 : yuvj422 ? 13 : pixelFormat === "yuv444p" ? 5 : pixelFormat === "yuv422p" || packed422 ? 4 : 0)), colorspace: 5, fullRange: fullRange ? 1 : 0 } } : {}),
      ptsSeconds: index / timescale,
      durationSeconds: 1 / timescale, keyframe: true, pictureType: 1 };
    frames.push(frame);
    if (packed422) packedVideoPackets.set(frame.native!, { pixels: samples[index]!.data, format: pixelFormat! });
    if (pixelFormat === "gbrp" || gray) rawVideoPackets.set(frame, { pixels: data, format: gray ? "gray" : "gbrp" });
    finishBenchmark?.();
  }
  return {
    containerFormat: "rawvideo", timescale, duration: count, durationSeconds: count / timescale,
    byteLength: bytes.length, metadata: {}, tracks: [{
      id: 1, type: "video", handlerType: "vide", timescale, duration: count,
      language: "und", enabled: true, width, height,
      codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", width, height, pixFmt: pixelFormat, sarWidth: 0, sarHeight: 1,
        ...(colorRange === 1 || colorRange === 2 ? { colorRange: colorRange === 2 ? "pc" : "tv", colorMetadata: { range: colorRange } } : {}) }],
      samples, decodedVideoFrames: frames
    }]
  };
}

export async function serializeRawVideo(track: MediaTrack, codec: string | undefined, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal, autoscale = true, output = true, onPacket?: (size: number, index: number, totalSize: number) => Promise<void>, benchmark?: () => () => void): Promise<Uint8Array> {
  if (codec !== undefined && codec !== "copy" && codec !== "rawvideo") throw new Error(`Unsupported rawvideo encoder '${codec}'`);
  const chunks: Uint8Array[] = [];
  let size = 0, reserved = 0;
  let finishBenchmark: (() => void) | undefined;
  const checkSize = (bytes: number) => {
    if (output) budget.checkOutputBytes(bytes);
    else if (bytes > reserved) {
      // Scratch holds both the packet chunks and their concatenated bytes.
      budget.allocateMemory((bytes - reserved) * 2);
      reserved = bytes;
    }
  };
  const append = (bytes: Uint8Array) => {
    size += bytes.byteLength;
    checkSize(size);
    budget.checkCpu();
    chunks.push(bytes);
    finishBenchmark?.();
    finishBenchmark = undefined;
  };
  if (codec === "copy") {
    for (const [index, sample] of track.samples.entries()) {
      const frame = track.decodedVideoFrames?.[index];
      // Y4M's AST exposes RGBA sample data while retaining the original planes.
      append(frame?.native && sample.data === frame.data ? frame.native.pixels : sample.data);
    }
  } else {
    const format = pixelFormat ?? track.codecDescriptions[0]?.pixFmt ?? "yuv420p";
    const first = track.decodedVideoFrames?.[0];
    for (let frame of track.decodedVideoFrames ?? []) {
      budget.checkCpu();
      // Automatic output scaling keeps the first frame's dimensions.
      if (autoscale && first && (frame.width !== first.width || frame.height !== first.height)) {
        budget.recordFrame(first.width, first.height);
        budget.allocateMemory(first.width * first.height * 4);
        let data = scaleVideoPicture(frame, first.width, first.height);
        if (!data) {
          budget.releaseMemory(first.width * first.height * 4);
          data = await scaleFrame(frame.data, frame.width, frame.height, first.width, first.height, budget, signal);
        }
        frame = { ...frame, width: first.width, height: first.height, data };
      }
      finishBenchmark = benchmark?.();
      if (format === "yuvj444p" || format === "yuvj422p") {
        const planeSize = frame.width * frame.height;
        const hsub = format === "yuvj422p" ? 2 : 1;
        const chromaWidth = Math.ceil(frame.width / hsub);
        const chromaSize = chromaWidth * frame.height;
        const length = planeSize + chromaSize * 2;
        checkSize(size + length);
        // Reserve the planar frame and its share of the final concatenated output.
        if (output) budget.allocateMemory(length * 2);
        const bytes = new Uint8Array(length);
        for (let pixel = 0; pixel < planeSize; pixel++) {
          if (pixel % 4096 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
          const r = frame.data[pixel * 4]!;
          const g = frame.data[pixel * 4 + 1]!;
          const b = frame.data[pixel * 4 + 2]!;
          // swscale carries RGB through 14-bit BT.601 samples, then expands
          // the range at 15-bit precision before rounding to the output planes.
          const y = ((8414 * r + 16519 * g + 3208 * b + 524544) >> 9) * 2;
          bytes[pixel] = Math.max(0, Math.min(255, (((y * 19077 - 39057361) >> 14) + 64) >> 7));
        }
        for (let chroma = 0; chroma < chromaSize; chroma++) {
          if (chroma % 4096 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
          const x = chroma % chromaWidth * hsub;
          const pixel = Math.floor(chroma / chromaWidth) * frame.width + x;
          let r = frame.data[pixel * 4]!;
          let g = frame.data[pixel * 4 + 1]!;
          let b = frame.data[pixel * 4 + 2]!;
          if (hsub === 2) {
            const next = (pixel + (x + 1 < frame.width ? 1 : 0)) * 4;
            r += frame.data[next]!;
            g += frame.data[next + 1]!;
            b += frame.data[next + 2]!;
          }
          // Subsample RGB pairs before rounding chroma; duplicate the odd edge.
          const u = ((-4865 * r - 9528 * g + 14392 * b + 4194560 * hsub) >> (8 + hsub)) * 2;
          const v = ((14392 * r - 12061 * g - 2332 * b + 4194560 * hsub) >> (8 + hsub)) * 2;
          bytes[planeSize + chroma] = Math.max(0, Math.min(255, (((u * 4663 - 9289992) >> 12) + 64) >> 7));
          bytes[planeSize + chromaSize + chroma] = Math.max(0, Math.min(255, (((v * 4663 - 9289992) >> 12) + 64) >> 7));
        }
        append(bytes);
      } else if (format === "yuv444p12le") {
        const native = frame.native;
        if (native?.format !== 131 || native.rgba !== frame.data || native.width !== frame.width || native.height !== frame.height) {
          throw new Error("yuv444p12le output requires retained 12-bit YUV444 planes");
        }
        append(native.pixels);
      } else if (format === "yuv422p" || format === "yuv444p" || format === "yuv444p10le" || format === "yuv444p16le" || format === "yuv420p16le") {
        const shift = format === "yuv444p10le" ? 2 : format === "yuv444p16le" || format === "yuv420p16le" ? 8 : 0;
        const chromaWidth = format === "yuv422p" || format === "yuv420p16le" ? Math.ceil(frame.width / 2) : frame.width;
        const chromaSize = chromaWidth * (format === "yuv420p16le" ? Math.ceil(frame.height / 2) : frame.height);
        checkSize(size + (frame.width * frame.height + 2 * chromaSize) * (shift ? 2 : 1));
        const native = frame.native;
        if (shift && native?.format === (shift === 2 ? 68 : format === "yuv420p16le" ? 45 : 49) && native.rgba === frame.data &&
            native.width === frame.width && native.height === frame.height) {
          append(native.pixels);
          continue;
        }
        if (shift && native?.format === 8 && native.rgba === frame.data &&
            native.width === frame.width && native.height === frame.height) {
          const lumaSize = frame.width * frame.height;
          const bytes = new Uint8Array((lumaSize + 2 * chromaSize) * 2);
          const view = new DataView(bytes.buffer);
          for (let index = 0; index < lumaSize; index++) {
            if (index % 4096 === 0) budget.checkCpu();
            const gray = native.pixels[index]!;
            // FFmpeg 7 swscale uses 15-bit intermediates for 10-bit output,
            // and 19-bit intermediates for 16-bit output. Convert range before rounding.
            const luma = shift === 2
              ? (((gray * 128 * 14071 + 33561947) >> 14) + 16) >> 5
              : (((gray * 2048 * 3517 + 134247788) >> 12) + 4) >> 3;
            view.setUint16(index * 2, luma, true);
          }
          for (let index = 0; index < chromaSize * 2; index++) {
            if (index % 4096 === 0) budget.checkCpu();
            view.setUint16((lumaSize + index) * 2, 128 << shift, true);
          }
          append(bytes);
          continue;
        }
        const converted = await formatYuv(frame, format === "yuv420p16le" ? "yuv420p" : format === "yuv422p" ? "yuv422p" : "yuv444p", signal);
        const pixels = converted.native!.pixels;
        if (shift) {
          const bytes = new Uint8Array(pixels.length * 2);
          const view = new DataView(bytes.buffer);
          for (let index = 0; index < pixels.length; index++) {
            if (index % 4096 === 0) budget.checkCpu();
            view.setUint16(index * 2, pixels[index]! << shift, true);
          }
          append(bytes);
        } else append(pixels);
      } else if (format === "yuyv422" || format === "uyvy422") {
        const lumaSize = frame.width * frame.height;
        const chromaWidth = Math.ceil(frame.width / 2);
        const chromaSize = chromaWidth * frame.height;
        checkSize(size + chromaSize * 4);
        const native = frame.native;
        const packet = native && packedVideoPackets.get(native);
        if (packet?.format === format && native?.rgba === frame.data &&
            native.width === frame.width && native.height === frame.height) {
          signal?.throwIfAborted();
          append(packet.pixels);
          continue;
        }
        const pixels = (await formatYuv(frame, "yuv422p", signal)).native!.pixels;
        const bytes = new Uint8Array(chromaSize * 4);
        const lumaOffset = format === "yuyv422" ? 0 : 1;
        for (let index = 0; index < chromaSize; index++) {
          if (index % 4096 === 0) budget.checkCpu();
          const luma = Math.floor(index / chromaWidth) * frame.width + index % chromaWidth * 2;
          bytes[index * 4 + lumaOffset] = pixels[luma]!;
          bytes[index * 4 + lumaOffset + 2] = pixels[luma + 1]!;
          bytes[index * 4 + 1 - lumaOffset] = pixels[lumaSize + index]!;
          bytes[index * 4 + 3 - lumaOffset] = pixels[lumaSize + chromaSize + index]!;
        }
        append(bytes);
      } else if (format === "yuv420p10le") {
        checkSize(size + (frame.width * frame.height +
          2 * Math.ceil(frame.width / 2) * Math.ceil(frame.height / 2)) * 2);
        append((await formatYuv(frame, format, signal)).native!.pixels);
      } else if (format === "yuva444p") {
        checkSize(size + frame.width * frame.height * 4);
        append((await formatYuv(frame, format, signal)).native!.pixels);
      } else if (format === "yuva420p") {
        const lumaSize = frame.width * frame.height;
        checkSize(size + 2 * lumaSize + 2 * Math.ceil(frame.width / 2) * Math.ceil(frame.height / 2));
        const native = frame.native;
        if (native?.format === 33 && native.rgba === frame.data && native.width === frame.width && native.height === frame.height) {
          append(native.pixels);
          continue;
        }
        append((await formatYuv(frame, "yuv420p", signal)).native!.pixels);
        const alpha = new Uint8Array(lumaSize);
        for (let pixel = 0; pixel < lumaSize; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          // swscale expands packed alpha to 14 bits before rounding to 8.
          alpha[pixel] = Math.min(255, Math.round(frame.data[pixel * 4 + 3]! * 257 / 256));
        }
        append(alpha);
      } else if (format === "nv12" || format === "nv21") {
        const lumaSize = frame.width * frame.height;
        const chromaSize = Math.ceil(frame.width / 2) * Math.ceil(frame.height / 2);
        checkSize(size + lumaSize + 2 * chromaSize);
        const pixels = (await formatYuv(frame, "yuv420p", signal)).native!.pixels;
        const bytes = new Uint8Array(lumaSize + 2 * chromaSize);
        bytes.set(pixels.subarray(0, lumaSize));
        const uOffset = format === "nv21" ? 1 : 0;
        for (let index = 0; index < chromaSize; index++) {
          if (index % 4096 === 0) budget.checkCpu();
          bytes[lumaSize + index * 2 + uOffset] = pixels[lumaSize + index]!;
          bytes[lumaSize + index * 2 + 1 - uOffset] = pixels[lumaSize + chromaSize + index]!;
        }
        append(bytes);
      } else if (format === "yuv420p") {
        checkSize(size + frame.width * frame.height + 2 * Math.ceil(frame.width / 2) * Math.ceil(frame.height / 2));
        append((await formatYuv(frame, format, signal)).native!.pixels);
      } else if (format === "gray" || format === "gray8" || format === "ya8") {
        const native = frame.native;
        if (format !== "ya8" && native?.format === 8 && native.rgba === frame.data &&
            native.width === frame.width && native.height === frame.height) {
          append(native.pixels);
          continue;
        }
        const channels = format === "ya8" ? 2 : 1;
        const length = frame.width * frame.height * channels;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        // The format filter has already converted RGB to full-range grayscale.
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          bytes[pixel * channels] = frame.data[pixel * 4]!;
          if (channels === 2) bytes[pixel * channels + 1] = frame.data[pixel * 4 + 3]!;
        }
        append(bytes);
      } else if (format === "rgb48be" || format === "rgba64be" || format === "rgb48le" || format === "rgba64le") {
        const littleEndian = format === "rgb48le" || format === "rgba64le";
        const channels = format === "rgba64be" || format === "rgba64le" ? 4 : 3;
        // swscale shifts planar GBRAP8 alpha into the high byte without replication.
        const alphaScale = track.codecDescriptions[0]?.pixFmt === "gbrap" ? 256 : 257;
        const native = frame.native?.rgba === frame.data && frame.native.width === frame.width && frame.native.height === frame.height
          ? frame.native : undefined;
        if (native?.format === (channels === 3 ? (littleEndian ? 35 : 34) : (littleEndian ? 105 : 104))) {
          append(native.pixels);
          continue;
        }
        const source = native && [34, 35, 104, 105].includes(native.format)
          ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
        const yuv16 = native?.format === 49 && native.colorspace === 5 && native.fullRange === 0
          ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
        const floatRgb = native && [175, 177].includes(native.format)
          ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
        const floatSample = floatRgb ? (offset: number): number => {
          // swscale rounds float32 products to nearest-even before RGB-to-YUV conversion.
          const value = Math.max(0, Math.min(65535, Math.fround(floatRgb.getFloat32(offset * 4, true) * 65535)));
          return value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
        } : undefined;
        const length = frame.width * frame.height * channels * 2;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        const view = new DataView(bytes.buffer);
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          const offset = pixel * channels * 2;
          if (source) {
            const sourceChannels = native!.format === 34 || native!.format === 35 ? 3 : 4;
            for (let channel = 0; channel < channels; channel++) {
              const sample = channel < sourceChannels
                ? source.getUint16((pixel * sourceChannels + channel) * 2, native!.format === 35 || native!.format === 105)
                : 65535;
              view.setUint16(offset + channel * 2, sample, littleEndian);
            }
            continue;
          }
          if (yuv16 || floatSample) {
            // Keep high-depth samples out of the 8-bit RGBA preview, without copying planes.
            const planeSize = frame.width * frame.height;
            let luma: number, chromaU: number, chromaV: number;
            if (floatSample) {
              const g = floatSample(pixel), b = floatSample(planeSize + pixel), r = floatSample(planeSize * 2 + pixel);
              luma = Math.floor((8414 * r + 16519 * g + 3208 * b) / 32768 + 4096.5);
              chromaU = Math.floor((-4865 * r - 9528 * g + 14392 * b) / 32768 + 32768.5);
              chromaV = Math.floor((14392 * r - 12061 * g - 2332 * b) / 32768 + 32768.5);
            } else {
              luma = yuv16!.getUint16(pixel * 2, true);
              chromaU = yuv16!.getUint16((planeSize + pixel) * 2, true);
              chromaV = yuv16!.getUint16((planeSize * 2 + pixel) * 2, true);
            }
            const y = (luma * 2 - 8192) * 9539 + 8192;
            const u = chromaU * 2 - 65536;
            const v = chromaV * 2 - 65536;
            view.setUint16(offset, Math.max(0, Math.min(65535, Math.floor((y + v * 13075) / 16384))), littleEndian);
            view.setUint16(offset + 2, Math.max(0, Math.min(65535, Math.floor((y - v * 6660 - u * 3209) / 16384))), littleEndian);
            view.setUint16(offset + 4, Math.max(0, Math.min(65535, Math.floor((y + u * 16525) / 16384))), littleEndian);
            if (channels === 4) view.setUint16(offset + 6,
              floatSample && native!.format === 177 ? floatSample(planeSize * 3 + pixel) : 65535, littleEndian);
            continue;
          }
          if (native?.format === 8) {
            // swscale widens gray8 directly to the high byte of each RGB component.
            for (let channel = 0; channel < 3; channel++) {
              view.setUint16(offset + channel * 2, native.pixels[pixel]! << 8, littleEndian);
            }
            if (channels === 4) view.setUint16(offset + 6, 65535, littleEndian);
            continue;
          }
          const r = frame.data[pixel * 4]!;
          const g = frame.data[pixel * 4 + 1]!;
          const b = frame.data[pixel * 4 + 2]!;
          // swscale converts RGB through 14-bit limited-range BT.601, then
          // uses 19-bit intermediates and rounded 13-bit inverse coefficients.
          const y = (((8414 * r + 16519 * g + 3208 * b + 524544) >> 9) * 8 - 8192) * 9539 + 8192;
          const u = ((-4865 * r - 9528 * g + 14392 * b + 4194560) >> 9) * 8 - 65536;
          const v = ((14392 * r - 12061 * g - 2332 * b + 4194560) >> 9) * 8 - 65536;
          view.setUint16(offset, Math.max(0, Math.min(65535, (y + v * 13075) >> 14)), littleEndian);
          view.setUint16(offset + 2, Math.max(0, Math.min(65535, (y - v * 6660 - u * 3209) >> 14)), littleEndian);
          view.setUint16(offset + 4, Math.max(0, Math.min(65535, (y + u * 16525) >> 14)), littleEndian);
          if (channels === 4) view.setUint16(offset + 6, frame.data[pixel * 4 + 3]! * alphaScale, littleEndian);
        }
        append(bytes);
      } else if (format === "gray10le") {
        const native = frame.native?.rgba === frame.data && frame.native.width === frame.width && frame.native.height === frame.height
          ? frame.native : undefined;
        if (!native || ![29, 30].includes(native.format)) throw new Error("gray10le output requires 16-bit grayscale input");
        const length = frame.width * frame.height * 2;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        const source = new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength);
        const view = new DataView(bytes.buffer);
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          const sample = source.getUint16(pixel * 2, native.format === 30);
          // Match the reference FFmpeg build's 16 slices; each restarts dithering.
          const row = Math.floor(pixel / frame.width) % Math.ceil(frame.height / 16);
          const dither = gray10Dither[row & 7]![(pixel % frame.width) & 7]!;
          // Adjust full-range endpoints before reducing depth, as swscale does.
          view.setUint16(pixel * 2, (sample - (sample >> 10) + dither) >> 6, true);
        }
        append(bytes);
      } else if (format === "gray16be" || format === "gray16le") {
        const littleEndian = format === "gray16le";
        const native = frame.native?.rgba === frame.data && frame.native.width === frame.width && frame.native.height === frame.height
          ? frame.native : undefined;
        if (native?.format === (littleEndian ? 30 : 29)) {
          append(native.pixels);
          continue;
        }
        const grayscale = native && [29, 30].includes(native.format)
          ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
        const planar = native && [0, 4, 5, 12, 13, 14, 33, 45, 49, 62, 68, 79].includes(native.format) ? native : undefined;
        const planarDepth = planar && [62, 68].includes(planar.format) ? 10
          : planar && [45, 49].includes(planar.format) ? 16 : 8;
        const planar16 = planar && planarDepth > 8
          ? new DataView(planar.pixels.buffer, planar.pixels.byteOffset, planar.pixels.byteLength) : undefined;
        const packed = native && [34, 35, 104, 105].includes(native.format) ? native : undefined;
        const rgb16 = packed ? new DataView(packed.pixels.buffer, packed.pixels.byteOffset, packed.pixels.byteLength) : undefined;
        const length = frame.width * frame.height * 2;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        const view = new DataView(bytes.buffer);
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          if (grayscale) {
            view.setUint16(pixel * 2, grayscale.getUint16(pixel * 2, native!.format === 30), littleEndian);
            continue;
          }
          if (native?.format === 8) {
            view.setUint16(pixel * 2, native.pixels[pixel]! * 257, littleEndian);
            continue;
          }
          // swscale's BT.601 RGB input uses 14-bit limited-range luma, then
          // expands at 19-bit precision before rounding to full-range 16-bit.
          const stride = packed && [104, 105].includes(packed.format) ? 8 : 6;
          const offset = pixel * stride;
          const sourceLittleEndian = packed?.format === 35 || packed?.format === 105;
          // Read retained luma words before range conversion, without the RGB8 preview.
          const sample = planar16 ? planar16.getUint16(pixel * 2, true) : planar?.pixels[pixel];
          const luma = rgb16
            // Packed RGB16 rounds to 16-bit limited luma before range expansion.
            ? Math.floor((8414 * rgb16.getUint16(offset, sourceLittleEndian) +
                16519 * rgb16.getUint16(offset + 2, sourceLittleEndian) +
                3208 * rgb16.getUint16(offset + 4, sourceLittleEndian)) / 32768 + 4096.5) / 4
            : planar
            ? sample! * 2 ** (14 - planarDepth)
            : (8414 * frame.data[pixel * 4]! + 16519 * frame.data[pixel * 4 + 1]! +
              3208 * frame.data[pixel * 4 + 2]! + 524544) >> 9;
          const gray = planar && (planar.fullRange || [12, 13, 14].includes(planar.format))
            ? planarDepth === 10 ? (sample! << 6) | (sample! >> 4) : planarDepth === 16 ? sample! : sample! * 257
            : (Math.floor((Math.min(luma * 32, 30189 * 16) * 4769 - 156229444) / 4096) + 4) >> 3;
          view.setUint16(pixel * 2, Math.max(0, Math.min(65535, gray)), littleEndian);
        }
        append(bytes);
      } else if (format === "grayf32le" || format === "gbrpf32le" || format === "gbrapf32le") {
        const planeSize = frame.width * frame.height;
        const channels = format === "grayf32le" ? 1 : format === "gbrapf32le" ? 4 : 3;
        const hasAlpha = ["rgba", "bgra", "gbrap", "rgba64be", "rgba64le", "gbrapf32le",
          "ya8", "yuva420p", "yuva444p", "pal8"].includes(track.codecDescriptions[0]?.pixFmt ?? "rgba");
        const length = planeSize * channels * 4;
        checkSize(size + length);
        const native = frame.native;
        if (native?.format === (channels === 1 ? 183 : channels === 3 ? 175 : 177) &&
            native.rgba === frame.data && native.width === frame.width && native.height === frame.height &&
            native.pixels.length === length) {
          append(native.pixels);
          continue;
        }
        const gray = channels > 1 && native && [8, 30].includes(native.format) && native.rgba === frame.data &&
          native.width === frame.width && native.height === frame.height ? native : undefined;
        const planar = channels === 1 && native?.rgba === frame.data &&
          native.width === frame.width && native.height === frame.height &&
          [0, 4, 5, 8, 12, 13, 14, 29, 30, 33, 79, 62, 68, 45, 49].includes(native.format) ? native : undefined;
        const depth = planar && [62, 68].includes(planar.format) ? 10
          : planar && [29, 30, 45, 49].includes(planar.format) ? 16 : 8;
        const expandedGray10 = planar?.format === 30 && track.codecDescriptions[0]?.pixFmt === "gray10le";
        const source = planar && depth > 8
          ? new DataView(planar.pixels.buffer, planar.pixels.byteOffset, planar.pixels.byteLength) : undefined;
        const gray16 = gray?.format === 30
          ? new DataView(gray.pixels.buffer, gray.pixels.byteOffset, gray.pixels.byteLength) : undefined;
        const packed = channels > 1 && native?.rgba === frame.data &&
          native.width === frame.width && native.height === frame.height &&
          [34, 35, 104, 105].includes(native.format) ? native : undefined;
        const rgb16 = packed ? new DataView(packed.pixels.buffer, packed.pixels.byteOffset, packed.pixels.byteLength) : undefined;
        const stride = packed && [104, 105].includes(packed.format) ? 8 : 6;
        const littleEndian = packed?.format === 35 || packed?.format === 105;
        const bytes = new Uint8Array(length);
        const view = new DataView(bytes.buffer);
        // swscale normalizes rounded 16-bit samples with a float32 multiplier.
        const normalize = Math.fround(1 / 65535);
        for (let pixel = 0; pixel < planeSize; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          if (gray) {
            // Keep native gray16 levels; widen gray8 before float normalization.
            const sample = (gray16 ? gray16.getUint16(pixel * 2, true) : gray.pixels[pixel]! << 8) * normalize;
            for (let channel = 0; channel < 3; channel++) {
              view.setFloat32((planeSize * channel + pixel) * 4, sample, true);
            }
            if (channels === 4) view.setFloat32((planeSize * 3 + pixel) * 4, 1, true);
            continue;
          }
          if (planar) {
            let sample = source ? source.getUint16(pixel * 2, planar.format !== 29) : planar.pixels[pixel]!;
            if (planar.format === 8) {
              // swscale's unscaled gray8 path normalizes directly, including black.
              view.setFloat32(pixel * 4, sample * Math.fround(1 / 255), true);
              continue;
            }
            // The decoder repeats gray10's high bits for gray16 output; float
            // conversion instead widens the original sample with zero low bits.
            if (expandedGray10) sample = (sample >> 6) << 6;
            // swscale's lumRangeFromJpeg16 converts 19-bit full-range luma
            // to limited range, then float output rounds to 16 bits.
            const luma = planar.fullRange === 1 || [12, 13, 14].includes(planar.format)
              ? ((sample << (19 - depth)) * 3517 + 134247788) >> 12
              : sample << (19 - depth);
            view.setFloat32(pixel * 4, ((luma + 4) >> 3) * normalize, true);
            continue;
          }
          const r = rgb16 ? rgb16.getUint16(pixel * stride, littleEndian) : frame.data[pixel * 4]!;
          const g = rgb16 ? rgb16.getUint16(pixel * stride + 2, littleEndian) : frame.data[pixel * 4 + 1]!;
          const b = rgb16 ? rgb16.getUint16(pixel * stride + 4, littleEndian) : frame.data[pixel * 4 + 2]!;
          const luma = rgb16
            ? Math.floor((8414 * r + 16519 * g + 3208 * b) / 32768 + 4096.5)
            : (8414 * r + 16519 * g + 3208 * b + 524544) >> 9;
          if (channels === 1) {
            // Float grayscale retains limited-range BT.601 luma.
            view.setFloat32(pixel * 4, luma * 4 * normalize, true);
            continue;
          }
          // Packed RGB16 rounds to YUV16 before the 19-bit inverse conversion;
          // RGB8 uses YUV14. Read native words without allocating another frame.
          const y = (luma * (rgb16 ? 2 : 8) - 8192) * 9539 + 8192;
          const u = (rgb16 ? Math.floor((-4865 * r - 9528 * g + 14392 * b) / 32768 + 32768.5) * 2
            : ((-4865 * r - 9528 * g + 14392 * b + 4194560) >> 9) * 8) - 65536;
          const v = (rgb16 ? Math.floor((14392 * r - 12061 * g - 2332 * b) / 32768 + 32768.5) * 2
            : ((14392 * r - 12061 * g - 2332 * b + 4194560) >> 9) * 8) - 65536;
          view.setFloat32(pixel * 4, Math.max(0, Math.min(65535, Math.floor((y - v * 6660 - u * 3209) / 16384))) * normalize, true);
          view.setFloat32((planeSize + pixel) * 4, Math.max(0, Math.min(65535, Math.floor((y + u * 16525) / 16384))) * normalize, true);
          view.setFloat32((planeSize * 2 + pixel) * 4, Math.max(0, Math.min(65535, Math.floor((y + v * 13075) / 16384))) * normalize, true);
          if (channels === 4) {
            // Planar alpha widens into the high byte; packed alpha first expands to 14 bits.
            const alpha = frame.data[pixel * 4 + 3]!;
            const expanded = track.codecDescriptions[0]?.pixFmt === "gbrap"
              ? alpha << 8 : ((alpha << 6) | (alpha >> 2)) * 4;
            view.setFloat32((planeSize * 3 + pixel) * 4, hasAlpha ? expanded * normalize : 1, true);
          }
        }
        append(bytes);
      } else if (format === "gbrp" || format === "gbrap") {
        const planeSize = frame.width * frame.height;
        const length = planeSize * (format === "gbrap" ? 4 : 3);
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        for (let pixel = 0; pixel < planeSize; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          bytes[pixel] = frame.data[pixel * 4 + 1]!;
          bytes[planeSize + pixel] = frame.data[pixel * 4 + 2]!;
          bytes[planeSize * 2 + pixel] = frame.data[pixel * 4]!;
          if (format === "gbrap") {
            const alpha = frame.data[pixel * 4 + 3]!;
            // swscale expands packed alpha to 14 bits before rounding back to 8.
            bytes[planeSize * 3 + pixel] = track.codecDescriptions[0]?.pixFmt === "gbrap"
              ? alpha : Math.min(255, Math.round(alpha * 257 / 256));
          }
        }
        append(bytes);
      } else if (format === "rgb565le" || format === "rgb565be" || format === "bgr565le" || format === "bgr565be") {
        const length = frame.width * frame.height * 2;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        const view = new DataView(bytes.buffer);
        const blueFirst = format.startsWith("bgr");
        const littleEndian = format.endsWith("le");
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          const high = frame.data[pixel * 4 + (blueFirst ? 2 : 0)]! >> 3;
          const green = frame.data[pixel * 4 + 1]! >> 2;
          const low = frame.data[pixel * 4 + (blueFirst ? 0 : 2)]! >> 3;
          view.setUint16(pixel * 2, (high << 11) | (green << 5) | low, littleEndian);
        }
        append(bytes);
      } else if (format === "rgb24" || format === "bgr24" || format === "rgba" || format === "bgra") {
        const channels = format === "rgba" || format === "bgra" ? 4 : 3;
        const blueFirst = format === "bgr24" || format === "bgra";
        const length = frame.width * frame.height * channels;
        checkSize(size + length);
        const bytes = new Uint8Array(length);
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) budget.checkCpu();
          bytes[pixel * channels] = frame.data[pixel * 4 + (blueFirst ? 2 : 0)]!;
          bytes[pixel * channels + 1] = frame.data[pixel * 4 + 1]!;
          bytes[pixel * channels + 2] = frame.data[pixel * 4 + (blueFirst ? 0 : 2)]!;
          if (channels === 4) bytes[pixel * channels + 3] = frame.data[pixel * 4 + 3]!;
        }
        append(bytes);
      } else throw new Error(`Unsupported rawvideo pixel format '${format}'`);
    }
  }
  if (onPacket) for (const [index, chunk] of chunks.entries()) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    await onPacket(chunk.byteLength, index, size);
  }
  // Copy packets borrow input storage; only the final buffer is newly owned.
  // Scratch serialization already reserves its concatenation in checkSize.
  if (codec === "copy" && output) budget.allocateMemory(size);
  return concatBytes(chunks);
}

// FFmpeg 7 falls back to 25 fps when setpts clears the filter's rate and durations.
export async function synchronizeRawVideoFrames(
  frames: MediaVideoFrame[], budget: MediaBudgetTracker, limit = Infinity, signal?: AbortSignal, rate = 25, statistics?: { duplicates: number }, mode: "cfr" | "vfr" | "vscfr" = "cfr", durationLimit = Infinity
): Promise<MediaVideoFrame[]> {
  const output: MediaVideoFrame[] = [];
  const previousCopies = [0, 0, 0];
  let nextPts = 0;
  for (let index = 0; index <= frames.length && output.length < limit; index++) {
    if (index % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
    budget.checkCpu();
    const frame = frames[index];
    let copies: number;
    let previous: number;
    if (frame) {
      // Automatic VSCFR skips initial padding only for an unshifted input or copyts.
      if (index === 0 && mode === "vscfr" && frame.ptsSeconds * rate >= 0.5) {
        nextPts = Math.round(frame.ptsSeconds * rate);
      }
      // FFmpeg adds a small positive bias before float32 rate-conversion rounding.
      const delta0 = frame.ptsSeconds * rate + 1 / 131072 - nextPts;
      const delta = delta0 + frame.durationSeconds * rate;
      if (mode === "vfr") {
        copies = delta <= -0.6 ? 0 : 1;
        previous = 0;
        if (delta > 0.6) nextPts = Math.round(frame.ptsSeconds * rate);
      } else {
        copies = delta < -1.1 ? 0 : delta > 1.1 ? Math.round(Math.fround(delta)) : 1;
        previous = delta0 > 1.1 ? Math.round(Math.fround(delta0 - 0.6)) : 0;
      }
      previousCopies.pop();
      previousCopies.unshift(previous);
    } else {
      // EOF repeats the last picture by the median of the last three duplication counts.
      copies = previous = [...previousCopies].sort((a, b) => a - b)[1]!;
    }
    if (!Number.isSafeInteger(copies)) throw new Error("Invalid output frame timestamp");
    for (let copy = 0; copy < copies && output.length < limit; copy++, nextPts++) {
      if (nextPts / rate >= durationLimit) return output;
      if (output.length % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
      const source = copy < previous && index > 0 ? frames[index - 1]! : frame!;
      budget.checkCpu();
      budget.checkSamples(output.length + 1);
      budget.checkDuration((output.length + 1) / rate);
      if (copy !== previous) {
        budget.recordFrame(source.width, source.height);
        if (statistics) statistics.duplicates++;
      }
      budget.allocateMemory(128);
      const duration = source.durationSeconds * rate;
      const lower = Math.floor(duration);
      // VFR retains packet duration, rounded to encoder ticks with exact halves to even.
      const durationTicks = mode !== "vfr" ? 1
        : duration - lower === 0.5 ? lower + Math.abs(lower % 2) : Math.round(duration);
      output.push({ ...source, ptsSeconds: nextPts / rate, durationSeconds: durationTicks / rate });
    }
  }
  return output;
}

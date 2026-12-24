import { apngSteps, blendApngPixels, decodeImage } from "@poe-code/image-ast/portable";
import { concatBytes, gcd } from "../binary.js";
import { buildProbeResultFromDoc, concatMp4, sliceMp4 } from "../mp4.js";
import type { MediaAstPlugin, MediaSample, MediaVideoFrame } from "../types.js";

export function apngAst(): MediaAstPlugin {
  return {
    id: "apng", formatName: "apng", formatLongName: "Animated Portable Network Graphics",
    extensions: ["apng"], mimeTypes: ["image/apng"], canDemux: true, canMux: false,
    supportedVideoCodecs: ["apng"], supportedAudioCodecs: [],
    detect(bytes) {
      if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return false;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let offset = 8; offset + 12 <= bytes.length;) {
        const type = view.getUint32(offset + 4);
        if (type === 0x6163544c) return true; // acTL precedes image data.
        if (type === 0x49444154 || type === 0x49454e44) return false;
        offset += view.getUint32(offset) + 12;
      }
      return false;
    },
    parse(bytes, options) {
      const budget = options?.budget;
      const timescale = 100000;
      const steps = apngSteps(bytes.length);
      let step = steps.next();
      let chunks: Uint8Array[] = [];
      let canvas: Uint8Array = new Uint8Array();
      let width = 0, height = 0, duration = 0, position = 8, plays = 1;
      let pixFmt = "rgba";
      let sarWidth: number | undefined, sarHeight: number | undefined;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const frames: MediaVideoFrame[] = [], samples: MediaSample[] = [];
      while (!step.done) {
        const value = step.value;
        budget?.checkCpu();
        if (value.kind === "read") {
          step = steps.next(bytes.subarray(value.position, value.position + value.length));
          continue;
        }
        if (value.kind === "chunk") {
          chunks.push(value.bytes);
        } else {
          const frame = value.frame;
          plays = frame.loop;
          // apngSteps has validated through the next fcTL/IEND. Retain the
          // original chunk span, not the standalone PNG used for decoding.
          let offset = position, started = false;
          while (position + 12 <= bytes.length) {
            budget?.checkCpu();
            const type = view.getUint32(position + 4);
            if (type === 0x49454e44) break; // IEND is not packet data.
            // Global pHYs applies to the entire animation, regardless of units.
            if (!frames.length && type === 0x70485973 && view.getUint32(position) === 9) {
              const x = view.getUint32(position + 8), y = view.getUint32(position + 12);
              if (x && y) {
                const divisor = gcd(x, y);
                sarWidth = x / divisor; sarHeight = y / divisor;
              }
            }
            if (type === 0x6663544c) {
              if (started) break;
              offset = position;
              started = true;
            }
            position += view.getUint32(position) + 12;
          }
          const packet = bytes.subarray(offset, position);
          width = frame.canvasWidth; height = frame.canvasHeight;
          budget?.recordFrame(width, height);
          budget?.checkSamples(frames.length + 1);
          const size = width * height * 4;
          // Canvas, decoded patch, disposal backup and retained displayed frame.
          budget?.allocateMemory(size * 4);
          if (!canvas.length) {
            budget?.allocateMemory(size);
            canvas = new Uint8Array(size);
          }
          const pngSize = chunks.reduce((total, chunk) => total + chunk.length, 0);
          budget?.allocateMemory(pngSize);
          const image = decodeImage(concatBytes(chunks));
          // Keep the source RGB24 format while compositing in the RGBA canvas.
          if (bytes[24] === 8 && bytes[25] === 2 && !image.hasAlpha) pixFmt = "rgb24";
          chunks = [];
          budget?.releaseMemory(pngSize);
          const previous = frame.dispose === 2 ? canvas.slice() : undefined;
          for (let y = 0; y < frame.height; y++) {
            const start = ((frame.y + y) * width + frame.x) * 4;
            blendApngPixels(canvas.subarray(start, start + frame.width * 4),
              image.data.subarray(y * frame.width * 4, (y + 1) * frame.width * 4), frame.blend);
          }
          // Quantize the original fcTL fraction in FFmpeg's native demux clock
          // before accumulating PTS. Zero numerator defaults to 1/15 second.
          const numerator = view.getUint16(offset + 28), denominator = view.getUint16(offset + 30) || 100;
          const ticks = Math.round(numerator ? numerator * timescale / denominator : timescale / 15);
          budget?.checkDuration((duration + ticks) / timescale);
          frames.push({ width, height, data: canvas.slice(), ptsSeconds: duration / timescale,
            durationSeconds: ticks / timescale, keyframe: true });
          // FFmpeg marks only full-canvas SOURCE/background-disposal packets as key.
          // PREVIOUS disposal on the first frame is treated as BACKGROUND.
          const isKeyframe = frame.width === width && frame.height === height && frame.x === 0 && frame.y === 0
            && (frame.blend === 0 || frame.dispose === 1 || (samples.length === 0 && frame.dispose === 2));
          samples.push({ data: packet, offset, dts: duration, pts: duration, cts: 0, duration: ticks,
            size: packet.length, isKeyframe, sampleDescriptionIndex: 1 });
          duration += ticks;
          if (previous) canvas = previous;
          else if (frame.dispose === 1) {
            for (let y = 0; y < frame.height; y++) {
              const start = ((frame.y + y) * width + frame.x) * 4;
              canvas.fill(0, start, start + frame.width * 4);
            }
          }
          budget?.releaseMemory(size * 3);
        }
        step = steps.next(new Uint8Array());
      }
      return {
        containerFormat: "apng", timescale, duration, durationSeconds: duration / timescale,
        tracks: [{ id: 1, type: "video", handlerType: "vide", timescale, duration,
          language: "und", enabled: true, width, height,
          codecDescriptions: [{ formatFourCC: "apng", codecName: "apng", codecTagString: "\0\0\0\0", width, height, pixFmt, sarWidth, sarHeight }],
          samples, decodedVideoFrames: frames, apngPlays: plays }], metadata: {}, byteLength: bytes.length
      };
    },
    serialize() { throw new Error("APNG output is not supported"); },
    probe(bytes, options) {
      return buildProbeResultFromDoc(this.parse(bytes, options), bytes.length, options?.filename ?? "input.apng", {
        ...options, formatName: "apng", formatLongName: "Animated Portable Network Graphics"
      });
    },
    concat: concatMp4,
    slice: sliceMp4
  };
}

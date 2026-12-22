import type { MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { meterFont8 } from "./ebur128-font.js";
import { parseFilterExpression } from "./filter-expression.js";
import { parseImageSize } from "./image-size.js";

/** A monitor consumes timestamps, not input pixels, and reuses its static graph raster. */
export async function* graphmonitorFrames(
  track: MediaTrack, expression: string, inputName: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<MediaVideoFrame> {
  const equal = expression.indexOf("=");
  const instance = equal < 0 ? expression : expression.slice(0, equal);
  const name = instance.split("@", 1)[0]!;
  const keys = ["size", "opacity", "mode", "flags", "rate"];
  const aliases: Record<string, string> = { s: "size", o: "opacity", m: "mode", f: "flags", r: "rate" };
  const options: Record<string, string> = {};
  for (const [index, part] of (equal < 0 ? [] : expression.slice(equal + 1).split(":")).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[index] : part.slice(0, separator);
    if (!key || !keys.includes(aliases[key] ?? key)) throw new Error(`${name}: unsupported option ${key}`);
    options[aliases[key] ?? key] = separator < 0 ? part : part.slice(separator + 1);
  }
  const dimensions = parseImageSize(options.size ?? "hd720");
  if (!dimensions || !Number.isSafeInteger(dimensions[0] * dimensions[1] * 4)) throw new Error(`${name}: invalid size`);
  const [width, height] = dimensions;
  const opacity = Math.fround(parseFilterExpression(options.opacity ?? "0.9", name, {}));
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error(`${name}: invalid opacity`);
  const rate = parseFilterExpression(options.rate ?? "25", name, { ntsc: 30000 / 1001, pal: 25, film: 24 });
  if (!Number.isFinite(rate) || rate <= 0 || rate > 2147483647) throw new Error(`${name}: invalid rate`);
  const mode = parseFilterExpression(options.mode ?? "full", name, { full: 0, compact: 1, nozero: 2 });
  if (!Number.isInteger(mode) || mode < 0 || mode > 3) throw new Error(`${name}: unsupported mode`);
  const flags = parseFilterExpression(options.flags ?? "queue", name, { none: 0, queue: 1, format: 64, size: 128 });
  if (!Number.isInteger(flags) || flags < 0 || flags > 193 || (flags & ~193) !== 0) throw new Error(`${name}: unsupported flags`);

  let first: number | undefined, last: number | undefined;
  const timestamps = track.decodedVideoFrames?.length
    ? (function* () { for (const frame of track.decodedVideoFrames!) yield frame.ptsSeconds; })()
    : (function* () { for (const sample of track.samples) yield sample.pts / track.timescale; })();
  let scanned = 0;
  for (const time of timestamps) {
    if (scanned++ % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    const pts = Math.sign(time) * Math.floor(Math.abs(time * rate) + 0.5);
    if (!Number.isSafeInteger(pts)) throw new Error(`${name}: invalid timestamp`);
    first ??= pts;
    last = Math.max(last ?? pts, pts);
  }
  if (first === undefined || last === undefined) return;
  const bytes = width * height * 4;
  signal?.throwIfAborted();
  budget.recordFrame(width, height);
  try {
    budget.allocateMemory(bytes);
    const data = new Uint8Array(bytes);
    const alpha = Math.trunc(255 * opacity);
    for (let offset = 3; offset < bytes; offset += 4) {
      data[offset] = alpha;
      if ((offset - 3) % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    }
    const text = async (x: number, y: number, value: string) => {
      // Native graphmonitor skips a whole label if it touches the bottom or right edge.
      if (y + 8 >= height || x + value.length * 8 >= width) return;
      for (let i = 0; i < value.length; i++) {
        if (i % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const glyph = meterFont8[value[i]!];
        for (let row = 0; row < 8; row++) for (let column = 0; column < 8; column++) {
          if (!((glyph?.[row] ?? 0) & (128 >> column))) continue;
          const offset = ((y + row) * width + x + i * 8 + column) * 4;
          data[offset] = data[offset + 1] = data[offset + 2] = 255;
        }
      }
    };
    const description = track.codecDescriptions[0];
    const audio = track.type === "audio";
    const pcm = description?.codecName.startsWith("pcm_") ? description.codecName.slice(4) : "";
    const sampleFormat = pcm.startsWith("s16") ? "s16" : pcm.startsWith("s24") || pcm.startsWith("s32") ? "s32"
      : pcm.startsWith("f32") ? "flt" : pcm.startsWith("f64") ? "dbl" : pcm === "u8" ? "u8" : undefined;
    const inputFormat = audio ? sampleFormat : description?.pixFmt;
    if ((flags & 64) && !inputFormat) throw new Error(`${name}: unknown input format`);
    const inputSize = audio ? `channels: ${description?.channels}`
      : `size: ${track.width ?? description?.width}x${track.height ?? description?.height}`;
    const items = async (x: number, y: number, input: boolean) => {
      const fields: string[] = [];
      if (flags & 64) fields.push(` | format: ${input ? inputFormat : "rgba"}`);
      if (flags & 128) fields.push(` | ${input ? inputSize : `size: ${width}x${height}`}`);
      // Keep the queue label and count separate: FFmpeg clips each draw independently.
      if ((flags & 1) && !(mode & 2)) fields.push(" | queue: ", "0");
      for (const field of fields) { await text(x, y, field); x += field.length * 8; }
    };
    const monitor = instance.includes("@") ? instance : `Parsed_${name}_0`;
    const nodes = [
      { label: monitor, filter: name, inputs: [inputName], outputs: ["format"] },
      { label: inputName, filter: track.type === "audio" ? "abuffer" : "buffer", inputs: [], outputs: [monitor] },
      { label: "out_0_0", filter: "buffersink", inputs: ["format"], outputs: [] },
      { label: "format", filter: "format", inputs: [monitor], outputs: ["out_0_0"] }
    ];
    let y = 0;
    for (const node of nodes) {
      // This single-filter graph consumes input before drawing, so all queues are empty.
      if (mode & 1) break;
      await text(0, y, node.label);
      await text(node.label.length * 8 + 10, y, node.filter);
      y += 10;
      for (const [index, source] of node.inputs.entries()) {
        const label = `in${index}: `;
        await text(10, y, label); await text(10 + label.length * 8, y, source);
        await items(20 + (label.length + source.length) * 8, y, source === inputName);
        y += 10;
      }
      y += 2;
      for (const [index, destination] of node.outputs.entries()) {
        const label = `out${index}: `;
        await text(10, y, label); await text(10 + label.length * 8, y, destination);
        await items(20 + (label.length + destination.length) * 8, y, node.label === inputName);
        y += 10;
      }
      y += 5;
    }
    for (let pts = first; pts <= last; pts++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (pts !== first) budget.recordFrame(width, height);
      budget.checkDuration((pts + 1) / rate);
      yield { width, height, data, ptsSeconds: pts / rate, durationSeconds: 1 / rate, keyframe: true };
    }
  } finally { budget.releaseMemory(bytes); }
}

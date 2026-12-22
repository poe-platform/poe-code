import type { MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";
import { parseImageSize } from "./image-size.js";
import { parseColorRgba } from "./ffmpeg-colors.js";

export async function renderDrawgraph(
  input: Iterable<{ ptsSeconds: number; filterMetadata?: Readonly<Record<string, string>> | undefined }>,
  expression: string,
  budget: MediaBudgetTracker,
  signal?: AbortSignal
): Promise<MediaTrack> {
  const equal = expression.indexOf("=");
  const name = (equal < 0 ? expression : expression.slice(0, equal)).split("@", 1)[0]!;
  const keys = ["m1", "fg1", "m2", "fg2", "m3", "fg3", "m4", "fg4", "bg", "min", "max", "mode", "slide", "size", "rate"];
  const options: Record<string, string> = {};
  for (const [index, part] of (equal < 0 ? [] : expression.slice(equal + 1).split(":")).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[index] : part.slice(0, separator);
    const value = separator < 0 ? part : part.slice(separator + 1);
    if (!key || ![...keys, "s", "r"].includes(key)) throw new Error(`${name}: unsupported option ${key}`);
    options[key === "s" ? "size" : key === "r" ? "rate" : key] = value;
  }
  const dimensions = parseImageSize(options.size ?? "900x256");
  if (!dimensions || !Number.isSafeInteger(dimensions[0] * dimensions[1] * 4)) throw new Error(`${name}: invalid size`);
  const [width, height] = dimensions;
  const rate = parseFilterExpression(options.rate ?? "25", name, { ntsc: 30000 / 1001, pal: 25, film: 24 });
  const min = Math.fround(parseFilterExpression(options.min ?? "-1", name, {}));
  const max = Math.fround(parseFilterExpression(options.max ?? "1", name, {}));
  if (!Number.isFinite(rate) || rate <= 0) throw new Error(`${name}: invalid rate`);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) throw new Error(`${name}: invalid range`);
  const mode = parseFilterExpression(options.mode ?? "line", name, { bar: 0, dot: 1, line: 2 });
  if (mode !== 0 && mode !== 1) throw new Error(`${name}: only bar and dot modes are supported`);
  const slide = parseFilterExpression(options.slide ?? "frame", name, { frame: 0, replace: 1, scroll: 2, rscroll: 3 });
  if (!Number.isInteger(slide) || slide < 0 || slide > 3) throw new Error(`${name}: invalid slide`);
  const background = parseColorRgba(options.bg ?? "white");
  const foreground = ["0xffff0000", "0xff00ff00", "0xffff00ff", "0xffffff00"];
  const bytes = width * height * 4;
  const frames: MediaVideoFrame[] = [];
  let canvas: Uint8Array | undefined;
  let x = 0;
  let updates = 0;
  let lastPts: number | undefined;
  let work = 0;
  try {
    for (const frame of input) {
      signal?.throwIfAborted();
      budget.recordFrame(width, height);
      if (!canvas) {
        budget.allocateMemory(bytes);
        canvas = new Uint8Array(bytes);
      }
      // Clear on wrap, overwrite one column, or shift the existing history.
      const clear = updates === 0 || (slide === 0 && x === width);
      if (x === width) x = slide === 2 ? width - 1 : 0;
      if (slide === 3) x = 0;
      for (let y = 0; y < height; y++) {
        const row = y * width * 4;
        if (slide === 2 && updates >= width) {
          for (let offset = row; offset < row + (width - 1) * 4; offset += 65536) {
            canvas.copyWithin(offset, offset + 4, Math.min(offset + 65540, row + width * 4));
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          }
        } else if (slide === 3) {
          for (let end = row + width * 4; end > row + 4; end -= 65536) {
            const start = Math.max(row + 4, end - 65536);
            canvas.copyWithin(start, start - 4, end - 4);
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          }
        }
        if (clear) {
          for (let column = 0; column < width; column++) {
            canvas.set(background, row + column * 4);
            if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          }
        } else canvas.set(background, row + x * 4);
        if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      for (let series = 0; series < 4; series++) {
        const raw = frame.filterMetadata?.[options[`m${series + 1}`] ?? ""];
        if (raw === undefined) continue;
        const value = Math.fround(Number.parseFloat(raw));
        if (!Number.isFinite(value)) continue;
        const y = Math.trunc(Math.fround(Math.fround(max - Math.max(min, Math.min(max, value))) /
          Math.fround(max - min)) * (height - 1));
        const evaluation = parseFilterExpressionSteps(options[`fg${series + 1}`] ?? foreground[series]!, name,
          { MIN: min, MAX: max, VAL: value });
        let color: number;
        for (;;) {
          const step = evaluation.next();
          if (step.done) { color = step.value; break; }
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        // Foreground expressions are packed 0xAABBGGRR values.
        const pixels = new DataView(canvas.buffer);
        const old = pixels.getUint32((y * width + x) * 4, true);
        const bg = (background[0]! | background[1]! << 8 | background[2]! << 16 | background[3]! << 24) >>> 0;
        for (let row = y; row < (mode === 0 ? height : y + 1); row++) {
          const offset = (row * width + x) * 4;
          // Preserve the next band's first row; recolor through this band's last row.
          const stop = mode === 0 && (
            old !== bg && pixels.getUint32(offset, true) !== old ||
            pixels.getUint32((Math.min(row + 1, height - 1) * width + x) * 4, true) !== old
          );
          pixels.setUint32(offset, color, true);
          if (stop) break;
          if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        }
      }
      const pts = Math.round(frame.ptsSeconds * rate);
      x++;
      updates++;
      budget.checkCpu();
      // Every input updates the history, including those sharing an output timestamp.
      if (pts === lastPts) continue;
      const duration = (pts + 1) / rate;
      budget.checkDuration(duration);
      budget.allocateMemory(bytes + 128);
      const data = new Uint8Array(bytes);
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        data.set(canvas.subarray(offset, offset + 65536), offset);
      }
      frames.push({ width, height, data, ptsSeconds: pts / rate, durationSeconds: 1 / rate, keyframe: true });
      lastPts = pts;
    }
  } finally {
    if (canvas) budget.releaseMemory(bytes);
  }
  return {
    id: 1, type: "video", handlerType: "vide", timescale: rate,
    duration: frames.length ? Math.round(frames.at(-1)!.ptsSeconds * rate) + 1 : 0,
    language: "und", enabled: true, width, height, samples: [], decodedVideoFrames: frames,
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", width, height, pixFmt: "rgba", sarWidth: 1, sarHeight: 1 }]
  };
}

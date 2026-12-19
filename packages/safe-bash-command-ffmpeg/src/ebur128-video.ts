import type { MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseFilterBoolean } from "./filter-boolean.js";
import { meterFont8, meterFont16 } from "./ebur128-font.js";

export function parseEbur128VideoOptions(options: string) {
  let video = false, width = 640, height = 480, meter = 9, gauge = 0;
  const audio: string[] = [];
  for (const option of options.split(":").filter(Boolean)) {
    const equal = option.indexOf("=");
    const key = equal < 0 ? "video" : option.slice(0, equal);
    const value = equal < 0 ? option : option.slice(equal + 1);
    if (key === "video") video = parseFilterBoolean(value, "ebur128: invalid video");
    else if (key === "size") {
      const dimensions = value.replaceAll("X", "x").replaceAll("/", "x").split("x").map(Number);
      [width = NaN, height = NaN] = dimensions;
      if (dimensions.length !== 2 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
          width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 4)) throw new Error("ebur128: invalid size");
    } else if (key === "meter" || key === "gauge") {
      const number = parseFilterExpression(value, "ebur128", key === "gauge"
        ? { momentary: 0, m: 0, shortterm: 1, s: 1 } : {});
      if (!Number.isFinite(number) || number < (key === "meter" ? 9 : 0) || number > (key === "meter" ? 18 : 1)) {
        throw new Error(`ebur128: invalid ${key}`);
      }
      const lower = Math.floor(number);
      const rounded = number - lower === 0.5 ? lower + lower % 2 : Math.round(number);
      if (key === "meter") meter = rounded;
      else gauge = rounded;
    } else audio.push(option);
  }
  if (video && (width < 640 || height < 480)) throw new Error("ebur128: minimum video size is 640x480");
  return { video, width, height, meter, gauge, audio: audio.join(":") };
}

export interface Ebur128Measurement {
  time: number;
  momentary: number;
  shortterm: number;
  integrated: number;
  range: number;
  target: number;
  offset: number;
  relative: boolean;
}

// The meter uses the EBU relative scale: -2*meter .. +meter LU, with a
// scrolling short-term history and an independently selected live gauge.
export function createEbur128Video(options: ReturnType<typeof parseEbur128VideoOptions>, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const { width, height, meter, gauge } = options;
  const graphHeight = height - 48, graphWidth = width - 76, gaugeX = width - 28;
  const frames: MediaVideoFrame[] = [];
  const track = {
    id: 1, type: "video", handlerType: "vide", timescale: 10, duration: 0,
    language: "und", enabled: true, width, height, samples: [],
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", width, height, pixFmt: "rgb24", sarWidth: 1, sarHeight: 1 }],
    decodedVideoFrames: frames
  } satisfies MediaTrack;
  const luToY = (value: number) => Math.trunc((3 * meter - Math.fround(Math.max(0, Math.min(3 * meter, value + 2 * meter)))) * graphHeight / (3 * meter));
  const references = new Set<number>();
  for (let lu = meter; lu >= -2 * meter; lu--) references.add(luToY(lu));
  const colors = [
    [221, 102, 102], [102, 102, 221], [150, 51, 51], [51, 51, 150],
    [221, 150, 150], [150, 150, 221], [221, 51, 51], [51, 51, 221],
    [221, 102, 102], [102, 221, 102], [150, 51, 51], [51, 150, 51],
    [221, 150, 150], [150, 221, 150], [221, 51, 51], [51, 221, 51]
  ];
  const color = (value: number, y: number) => colors[8 * Number(y < luToY(-1)) +
    4 * Number(references.has(y)) + 2 * Number(y >= value) + Number(y > luToY(1))]!;
  const text = (data: Uint8Array, x: number, y: number, value: string, tall: boolean) => {
    const font = tall ? meterFont16 : meterFont8;
    const rows = tall ? 16 : 8;
    for (const [i, char] of [...value].entries()) {
      const glyph = font[char];
      for (let row = 0; row < rows; row++) for (let column = 0; column < 8; column++) {
        if (x + i * 8 + column >= width) continue;
        const offset = ((y + row) * width + x + i * 8 + column) * 4;
        const lit = (glyph?.[row] ?? 0) & (128 >> column);
        data[offset] = lit && tall ? 221 : 0;
        data[offset + 1] = lit ? tall ? 221 : 150 : 0;
        data[offset + 2] = lit && !tall ? 150 : 0;
      }
    }
  };
  return { track, async render(measurement: Ebur128Measurement) {
    signal?.throwIfAborted();
    budget.recordFrame(width, height);
    budget.allocateMemory(width * height * 4);
    const previous = frames.at(-1)?.data;
    const data = previous ? previous.slice() : new Uint8Array(width * height * 4);
    if (!previous) {
      for (let row = 0; row < height; row++) {
        for (let x = 0; x < width; x++) data[(row * width + x) * 4 + 3] = 255;
        if (row % 16 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      text(data, 8, 24, " LU", false);
      for (let lu = meter; lu >= -2 * meter; lu--) {
        text(data, 8 + (Math.abs(lu) < 10 ? 8 : 0), 36 + luToY(lu),
          `${lu < 0 ? "-" : lu > 0 ? "+" : " "}${Math.abs(lu)}`, false);
      }
      for (const [x, w] of [[40, graphWidth], [gaugeX, 20]]) {
        for (let column = x!; column < x! + w!; column++) {
          data.set([0, 255, 0], (39 * width + column) * 4);
          data.set([0, 255, 0], ((40 + graphHeight) * width + column) * 4);
        }
        for (let y = 40; y < 40 + graphHeight; y++) {
          data.set([0, 255, 0], (y * width + x! - 1) * 4);
          data.set([0, 255, 0], (y * width + x! + w!) * 4);
        }
      }
    }
    const history = luToY(measurement.shortterm - measurement.target);
    const live = luToY((gauge ? measurement.shortterm : measurement.momentary) - measurement.target);
    for (let y = 0; y < graphHeight; y++) {
      const row = ((y + 40) * width + 40) * 4;
      if (previous) data.copyWithin(row, row + 4, row + graphWidth * 4);
      else {
        const background = color(Infinity, y);
        for (let x = 0; x < graphWidth; x++) data.set(background, row + x * 4);
      }
      data.set(color(history, y), row + (graphWidth - 1) * 4);
      const gaugeColor = color(live, y);
      for (let x = 0; x < 20; x++) data.set(gaugeColor, ((y + 40) * width + gaugeX + x) * 4);
      if (y % 16 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    }
    const fixed = (value: number) => value.toFixed(1).padStart(6);
    text(data, 8, 4, `TARGET:${measurement.target} LUFS    M:${fixed(measurement.momentary - measurement.offset)} S:${fixed(measurement.shortterm - measurement.offset)}     I:${fixed(measurement.integrated - measurement.offset)} ${measurement.relative ? "LU" : "LUFS"}       LRA:${fixed(measurement.range)} LU     `, true);
    const pts = Math.sign(measurement.time) * Math.floor(Math.abs(measurement.time) * 10 + 0.5);
    frames.push({ width, height, data, ptsSeconds: pts / 10, durationSeconds: 0.1, keyframe: true });
    track.duration = pts + 1;
  } };
}

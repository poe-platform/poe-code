import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import glyphs from "./oscilloscope-font.json" with { type: "json" };

export function createWaveform(options: Record<string, number>, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const { mode, display, mirror, envelope, filter } = options;
  if (filter !== 0 && filter !== 4 && filter !== 5) throw new Error("waveform: this filter requires YUV input; the portable scope supports RGB lowpass, color and acolor");
  const components = [0, 1, 2].filter(c => options.components! & (1 << c));
  if (!components.length) throw new Error("waveform: no selected component exists in RGB input");
  const intensity = Math.trunc(Math.fround(options.intensity! * 255));
  const tint0 = Math.trunc(Math.fround(Math.fround(0.5 * Math.fround(options.tint0! + 1)) * 255));
  const tint1 = Math.trunc(Math.fround(Math.fround(0.5 * Math.fround(options.tint1! + 1)) * 255));
  let peaks: Uint16Array | undefined;
  let previousLength = 0;
  const checkpoint = async () => { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); };
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    const retained = frame.native;
    const native = filter === 0 && !options.graticule && retained?.format === 5 &&
      retained.rgba === frame.data && retained.width === frame.width && retained.height === frame.height ? retained : undefined;
    const length = mode ? frame.width : frame.height;
    const width = mode ? length * (display === 2 ? components.length : 1) : 256 * (display === 1 ? components.length : 1);
    const height = mode ? 256 * (display === 1 ? components.length : 1) : length * (display === 2 ? components.length : 1);
    budget.recordFrame(width, height);
    const size = width * height;
    // Native output owns both the planar samples and their RGBA view.
    budget.allocateMemory(size * (native ? 7 : 4));
    const data = new Uint8Array(size * (native ? 3 : 4));
    for (let pixel = 0; pixel < width * height; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      if (native) data[size + pixel] = data[2 * size + pixel] = 127;
      else data[pixel * 4 + 3] = 255;
    }
    if (envelope! >= 2 && (!peaks || previousLength !== length)) {
      if (peaks) budget.releaseMemory(peaks.byteLength);
      budget.allocateMemory(length * components.length * 4);
      peaks = new Uint16Array(length * components.length * 2);
      for (let i = 0; i < peaks.length; i += 2) peaks[i] = 255;
      previousLength = length;
    }
    for (const [index, component] of components.entries()) {
      const valueOffset = display === 1 ? index * 256 : 0;
      const positionOffset = display === 2 ? index * length : 0;
      const plane = native && display !== 0 ? 0 : component;
      const background = native && plane !== 0 ? 127 : 0;
      const offset = (position: number, value: number) => {
        const pixel = mode ? (valueOffset + value) * width + positionOffset + position
          : (positionOffset + position) * width + valueOffset + value;
        return native ? plane * size + pixel : pixel * 4 + component;
      };
      for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
        if (pixel % 4096 === 0) await checkpoint();
        const value = native ? native.pixels[component * frame.width * frame.height + pixel]! : frame.data[pixel * 4 + component]!;
        const position = mode ? pixel % frame.width : Math.trunc(pixel / frame.width);
        const out = offset(position, mirror ? 255 - value : value);
        if (filter === 4) data[out] = value;
        else data[out] = Math.min(255, data[out]! + intensity);
        if (native && display !== 0 && data[out]) {
          data[size + out] = tint0;
          data[2 * size + out] = tint1;
        }
        if (filter === 4 || filter === 5) for (let c = 0; c < 3; c++) {
          if (c !== component) data[out - component + c] = frame.data[pixel * 4 + c]!;
        }
      }
      if (envelope) for (let position = 0; position < length; position++) {
        if (position % 16 === 0) await checkpoint();
        let min = 255, max = -1;
        // Native excludes the final bin when finding an envelope.
        for (let value = 0; value < 255; value++) if (data[offset(position, value)] !== background) {
          min = Math.min(min, value); max = value;
        }
        if (envelope & 1) {
          if (min < 255) data[offset(position, min)] = 255;
          if (max >= 0) data[offset(position, max)] = 255;
        }
        if (peaks) {
          const peak = (index * length + position) * 2;
          peaks[peak] = Math.min(peaks[peak]!, min);
          peaks[peak + 1] = Math.max(peaks[peak + 1]!, max);
          data[offset(position, peaks[peak]!)] = 255;
          data[offset(position, peaks[peak + 1]!)] = 255;
        }
      }
    }
    if (options.graticule) {
      const lines = options.scale === 0 ? [["16", 16], ["128", 128], ["235", 235]] as const
        : options.scale === 1 ? [["0", 16], ["175", 71], ["350", 126], ["525", 180], ["700", 235]] as const
        : [["0", 16], ["25", 71], ["50", 126], ["75", 180], ["100", 235]] as const;
      const opacity = options.opacity!, inverse = Math.fround(1 - opacity);
      // The native graticule colors are in GBR plane order.
      const color = options.graticule === 2 ? [255, 255, 0] : [0, 255, 0];
      const blend = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        for (let c = 0; c < 3; c++) {
          const pos = (y * width + x) * 4 + c;
          const value = options.graticule === 3 ? 255 - data[pos]! : color[c]!;
          data[pos] = Math.trunc(Math.fround(Math.fround(value * opacity) + Math.fround(data[pos]! * inverse)));
        }
      };
      const count = display === 0 ? 1 : components.length;
      for (let index = 0; index < count; index++) {
        const valueOffset = display === 1 ? index * 256 : 0;
        const positionOffset = display === 2 ? index * length : 0;
        for (const [text, value] of lines) {
          await checkpoint();
          const bin = valueOffset + (mirror ? 255 - value : value);
          for (let position = 0; position < length; position += (options.flags! & 2) + 1) {
            if (position % 4096 === 0) await checkpoint();
            if (mode) blend(positionOffset + position, bin);
            else blend(bin, positionOffset + position);
          }
          if (options.flags! & 1) for (const [i, character] of [...text].entries()) {
            const glyph = glyphs[character as keyof typeof glyphs];
            const textPosition = bin - 10 < 0 ? 4 : bin - 10;
            for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (glyph[y]! & (128 >> x)) {
              if (mode) blend(positionOffset + 2 + i * 8 + x, textPosition + y);
              else blend(textPosition + 7 - y, positionOffset + 2 + i * 10 + x);
            }
          }
        }
      }
    }
    if (native) {
      await checkpoint();
      const output = { ...frame, width, height, native: { ...native, width, height, pixels: data } };
      const rgba = scaleVideoPicture(output, width, height)!;
      return { ...output, data: rgba, native: { ...output.native, rgba } };
    }
    const { native: ignoredNative, ...rest } = frame;
    return { ...rest, width, height, data };
  };
}

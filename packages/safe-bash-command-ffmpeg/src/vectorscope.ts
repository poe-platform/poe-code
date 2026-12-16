import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { visualizationOptions } from "./visualization-options.js";

export function createVectorscope(arguments_: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const options = visualizationOptions("vectorscope", arguments_);
  const { mode, envelope } = options;
  const low = Math.trunc(Math.fround(options.lthreshold! * 255));
  const high = Math.trunc(Math.fround(options.hthreshold! * 255));
  if (low > high) throw new Error("vectorscope: low threshold should be less than high threshold");
  // FFmpeg's RGB input is planar GBR: axis numbers select planes, not RGB order.
  const xComponent = [1, 2, 0][options.x!]!, yComponent = [1, 2, 0][options.y!]!;
  const densityComponent = xComponent === yComponent ? 1 : 3 - xComponent - yComponent;
  const intensity = Math.trunc(Math.fround(options.intensity! * 255));
  let peak: Uint8Array | undefined;
  const checkpoint = async () => { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); };
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    budget.recordFrame(256, 256);
    budget.allocateMemory(256 * 256 * 4);
    if (envelope! >= 2 && !peak) {
      budget.allocateMemory(256 * 256);
      peak = new Uint8Array(256 * 256);
    }
    const data = new Uint8Array(256 * 256 * 4);
    for (let pixel = 0; pixel < 256 * 256; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      data[pixel * 4 + 3] = 255;
    }
    for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      const x = frame.data[pixel * 4 + xComponent]!, y = frame.data[pixel * 4 + yComponent]!;
      const z = frame.data[pixel * 4 + densityComponent]!;
      if (z < low || z > high) continue;
      const offset = ((255 - y) * 256 + x) * 4;
      const density = offset + densityComponent;
      if (mode === 2) {
        if (!data[density]) data[density] = Math.min(255, x + y);
      } else if (mode === 4) data[density] = Math.max(z, data[density]!);
      else data[density] = Math.min(255, data[density]! + intensity);
      if (mode === 2 || mode === 3 || mode === 4) {
        data[offset + xComponent] = x;
        data[offset + yComponent] = y;
      }
    }
    if (peak) for (let pixel = 0; pixel < 256 * 256; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      if (data[pixel * 4 + densityComponent]) peak[pixel] = 1;
    }
    const boundary = (pixel: number, sample: (pixel: number) => number) =>
      sample(pixel) && (pixel % 256 === 0 || pixel % 256 === 255 || pixel < 256 || pixel >= 255 * 256 ||
        !sample(pixel - 1) || !sample(pixel + 1) || !sample(pixel - 256) || !sample(pixel + 256));
    if (envelope) for (let pixel = 0; pixel < 256 * 256; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      const offset = pixel * 4, density = offset + densityComponent;
      if ((envelope! & 1) && boundary(pixel, p => data[p * 4 + densityComponent]!)) data[density] = 255;
      if (peak && boundary(pixel, p => peak![p]!)) data[density] = 255;
    }
    for (let pixel = 0; pixel < 256 * 256; pixel++) {
      if (pixel % 4096 === 0) await checkpoint();
      const offset = pixel * 4, density = data[offset + densityComponent]!;
      if (mode === 0 && density) {
        data[offset + xComponent] = Math.max(0, Math.min(255, Math.trunc(Math.fround(density + Math.fround(density * options.tint0!)))));
        data[offset + yComponent] = Math.max(0, Math.min(255, Math.trunc(Math.fround(data[offset + densityComponent]! + Math.fround(data[offset + densityComponent]! * options.tint1!)))));
      } else if ((mode === 1 || mode === 5) && !density) {
        const x = pixel % 256, y = 255 - Math.trunc(pixel / 256);
        data[offset + xComponent] = x;
        data[offset + yComponent] = y;
        data[offset + densityComponent] = mode === 1 ? 128 : Math.trunc(128 * Math.SQRT2 - Math.hypot(y - 128, x - 128));
      }
    }
    // Native RGB vectorscopes do not draw YUV graticules or apply colorspace/tints to them.
    const { native: ignoredNative, ...rest } = frame;
    return { ...rest, width: 256, height: 256, data };
  };
}

import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { paletteLab, paletteRgb } from "./palettegen-color.js";

interface Color { lab: [number, number, number]; count: number }
interface Box { start: number; end: number; average: [number, number, number]; weight: number; score: number; axes: number[] }

export async function palettegen(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let reserve = true, maxColors = 256, diff = false;
  for (const option of argument ? argument.split(":") : []) {
    const equal = option.indexOf("=");
    const key = option.slice(0, equal), value = option.slice(equal + 1);
    if (equal < 0) throw new Error("palettegen: unsupported option");
    if (key === "reserve_transparent") reserve = parseFilterBoolean(value, "palettegen: invalid reserve_transparent");
    else if (key === "max_colors") {
      maxColors = Number(value);
      if (!Number.isInteger(maxColors) || maxColors < 2 || maxColors > 256) throw new Error("palettegen: invalid max_colors");
    } else if (key === "stats_mode" && ["full", "diff", "0", "1"].includes(value)) diff = value === "diff" || value === "1";
    else throw new Error("palettegen: unsupported option");
  }
  const capacity = maxColors - (reserve ? 1 : 0);
  if (capacity < 2) throw new Error("palettegen: max_colors=2 requires reserve_transparent=0");
  signal?.throwIfAborted();
  if (!frames.length) return [];
  let scratchBytes = 0, outputBytes = 0;
  try {
    // Covers Map/array overhead, boxes, and the small final palette. Charge each
    // histogram entry before insertion; input frames already belong to the caller.
    scratchBytes = 1024 + capacity * 256;
    budget.allocateMemory(scratchBytes);
    const histogram = new Map<number, Color>();
    for (const [index, frame] of frames.entries()) {
      if (!Number.isSafeInteger(frame.width * frame.height) || frame.width <= 0 || frame.height <= 0 ||
          frame.data.length !== frame.width * frame.height * 4) throw new Error("palettegen: invalid RGBA frame");
      const previous = diff ? frames[index - 1] : undefined;
      if (previous && (previous.width !== frame.width || previous.height !== frame.height)) {
        throw new Error("palettegen: diff frames must have matching dimensions");
      }
      // Read the already-retained preceding frame directly; no frame copy or
      // additional live video buffer is needed for diff statistics.
      for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
        if (pixel % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        const offset = pixel * 4;
        if (frame.data[offset + 3] !== 255) throw new Error("palettegen: requires opaque input");
        if (previous && frame.data[offset] === previous.data[offset] && frame.data[offset + 1] === previous.data[offset + 1] &&
            frame.data[offset + 2] === previous.data[offset + 2]) continue;
        const data = previous?.data ?? frame.data;
        const color = data[offset]! << 16 | data[offset + 1]! << 8 | data[offset + 2]!;
        const entry = histogram.get(color);
        if (entry) entry.count++;
        else {
          scratchBytes += 192;
          budget.allocateMemory(192);
          histogram.set(color, { lab: paletteLab(color), count: 1 });
        }
      }
    }
    // References are budgeted separately, including spare array capacity. All
    // histogram scans and in-place sorting cooperate, even for many unique colors.
    scratchBytes += histogram.size * 16;
    budget.allocateMemory(histogram.size * 16);
    const colors: Color[] = [];
    for (const color of histogram.values()) {
      if (colors.length % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      colors.push(color);
    }
    // Weighted median cut follows FFmpeg 7.0.2 vf_palettegen.c (Stupeflix,
    // Clément Bœsch), LGPL-2.1-or-later; see LICENSE.
    const boxes: Box[] = [];
    async function boxStats(start: number, end: number): Promise<Box> {
      const average: [number, number, number] = [0, 0, 0], errors = [0, 0, 0];
      let weight = 0;
      for (let index = start; index < end; index++) {
        if (index % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        const color = colors[index]!;
        weight += color.count;
        for (let axis = 0; axis < 3; axis++) average[axis]! += color.lab[axis]! * color.count;
      }
      for (let axis = 0; axis < 3; axis++) average[axis] = Math.trunc(average[axis]! / weight);
      for (let index = start; index < end; index++) {
        if (index % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        const color = colors[index]!;
        for (let axis = 0; axis < 3; axis++) errors[axis]! += (color.lab[axis]! - average[axis]!) ** 2 * color.count;
      }
      const axes = [0, 1, 2].sort((a, b) => errors[b]! - errors[a]! || a - b);
      return { start, end, average, weight, score: errors[axes[0]!]!, axes };
    }
    boxes.push(await boxStats(0, colors.length));
    while (boxes.length < capacity) {
      let selected = -1;
      for (let index = 0; index < boxes.length; index++) {
        const box = boxes[index]!;
        if (box.end - box.start > 1 && (selected < 0 || box.score > boxes[selected]!.score)) selected = index;
      }
      if (selected < 0) break;
      const box = boxes[selected]!;
      const compare = (left: Color, right: Color) => {
        for (const axis of box.axes) {
          const delta = left.lab[axis]! - right.lab[axis]!;
          if (delta) return delta;
        }
        return 0;
      };
      // Heapsort avoids an unbounded synchronous Array.sort and extra color copies.
      let work = 0;
      const length = box.end - box.start;
      for (let step = Math.floor(length / 2) - 1; step > -length; step--) {
        let root = Math.max(0, step), end = length;
        if (step < 0) {
          end = length + step;
          [colors[box.start], colors[box.start + end]] = [colors[box.start + end]!, colors[box.start]!];
        }
        while (2 * root + 1 < end) {
          if (++work % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          let child = 2 * root + 1;
          if (child + 1 < end && compare(colors[box.start + child]!, colors[box.start + child + 1]!) < 0) child++;
          if (compare(colors[box.start + root]!, colors[box.start + child]!) >= 0) break;
          [colors[box.start + root], colors[box.start + child]] = [colors[box.start + child]!, colors[box.start + root]!];
          root = child;
        }
      }
      let split = box.start, weight = 0;
      const median = Math.floor((box.weight + 1) / 2);
      for (; split < box.end - 2; split++) {
        if (split % 256 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        weight += colors[split]!.count;
        if (weight > median) break;
      }
      boxes[selected] = await boxStats(box.start, split + 1);
      boxes.push(await boxStats(split + 1, box.end));
    }
    const palette = boxes.map(box => paletteRgb(box.average)).sort((a, b) => a - b);
    await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
    budget.recordFrame(16, 16);
    outputBytes = 1024;
    budget.allocateMemory(outputBytes);
    const data = new Uint8Array(outputBytes);
    for (let index = 0; index < 256; index++) {
      const color = palette[Math.min(index, palette.length - 1)]!;
      data[index * 4] = color >>> 16;
      data[index * 4 + 1] = color >>> 8 & 255;
      data[index * 4 + 2] = color & 255;
      data[index * 4 + 3] = 255;
    }
    if (reserve) data.set([0, 255, 0, 0], 255 * 4);
    const output: MediaVideoFrame = { width: 16, height: 16, data, ptsSeconds: 0,
      durationSeconds: frames[0]!.durationSeconds, keyframe: true };
    outputBytes = 0;
    return [output];
  } finally {
    budget.releaseMemory(scratchBytes + outputBytes);
  }
}

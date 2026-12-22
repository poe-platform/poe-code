import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { paletteLab } from "./palettegen-color.js";

// Preserve equal-coordinate ordering from FFmpeg 7.0.2 libavutil/qsort.h.
// Copyright (c) 2012 Michael Niedermayer. LGPL-2.1-or-later; see LICENSE.
function sortAxis(indices: Uint16Array, labs: Int32Array, axis: number, start = 0, end = indices.length - 1): void {
  const compare = (a: number, b: number) => labs[indices[a]! * 3 + axis]! - labs[indices[b]! * 3 + axis]!;
  const swap = (a: number, b: number) => { const value = indices[a]!; indices[a] = indices[b]!; indices[b] = value; };
  while (start < end) {
    if (start === end - 1) {
      if (compare(start, end) > 0) swap(start, end);
      break;
    }
    let checkSorted = false, left = start + 1, right = end - 2, mid = start + ((end - start) >> 1);
    if (compare(start, end) > 0) {
      if (compare(end, mid) > 0) swap(start, mid);
      else swap(start, end);
    } else if (compare(start, mid) > 0) swap(start, mid);
    else checkSorted = true;
    if (compare(mid, end) > 0) { swap(mid, end); checkSorted = false; }
    if (start === end - 2) break;
    swap(end - 1, mid);
    while (left <= right) {
      while (left <= right && compare(left, end - 1) < 0) left++;
      while (left <= right && compare(right, end - 1) > 0) right--;
      if (left <= right) { swap(left, right); left++; right--; }
    }
    swap(end - 1, left);
    if (checkSorted && (mid === left - 1 || mid === left)) {
      mid = start;
      while (mid < end && compare(mid, mid + 1) <= 0) mid++;
      if (mid === end) break;
    }
    // Recurse into the smaller partition to bound stack depth.
    if (end - left < left - start) {
      sortAxis(indices, labs, axis, left + 1, end);
      end = right;
    } else {
      sortAxis(indices, labs, axis, start, right);
      start = left + 1;
    }
  }
}

// FFmpeg's debug graph uses RGB-sorted palette indices and integer Oklab boxes.
export async function writePaletteTree(
  data: Uint8Array, transparent: number, file: string, budget: MediaBudgetTracker,
  writeReport: (file: string, text: string) => Promise<void>, signal?: AbortSignal
): Promise<void> {
  // 256 palette entries, Lab triples, used flags, sort indices and bounded
  // recursion frames. Report reservations below cover rows, joining and UTF-8.
  let retainedBytes = 256 * (4 + 12 + 1 + 2 + 128), outputBytes = 0;
  try {
    budget.allocateMemory(retainedBytes);
    const palette = new Uint32Array(256), labs = new Int32Array(256 * 3);
    const used = new Uint8Array(256), candidates = new Uint16Array(256);
    for (let i = 0; i < 256; i++) {
      const at = i * 4;
      palette[i] = (data[at + 3]! << 24 | data[at]! << 16 | data[at + 1]! << 8 | data[at + 2]!) >>> 0;
    }
    if (transparent >= 0) [palette[transparent], palette[255]] = [palette[255]!, palette[transparent]!];
    palette.subarray(0, transparent >= 0 ? 255 : 256).sort((a, b) => (a & 0xffffff) - (b & 0xffffff));
    for (let i = 0; i < 256; i++) {
      labs.set(paletteLab(palette[i]! & 0xffffff), i * 3);
      if (palette[i]! >>> 24 !== 255 || (i > 0 && palette[i] === palette[i - 1])) used[i] = 1;
    }
    const rows: string[] = [];
    const append = (row: string) => {
      outputBytes += row.length;
      budget.checkOutputBytes(outputBytes);
      rows.push(row);
    };
    retainedBytes += 512;
    budget.allocateMemory(512);
    append("digraph {\n    node [style=filled fontsize=10 shape=box]\n");
    const visit = async (min: number[], max: number[], parent: number, depth: number): Promise<void> => {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      let count = 0;
      const low = [65535, 65535, 65535], high = [-65535, -65535, -65535];
      for (let i = 0; i < 256; i++) {
        if (used[i]) continue;
        const at = i * 3;
        if (labs[at]! < min[0]! || labs[at]! > max[0]! || labs[at + 1]! < min[1]! ||
            labs[at + 1]! > max[1]! || labs[at + 2]! < min[2]! || labs[at + 2]! > max[2]!) continue;
        candidates[count++] = i;
        for (let axis = 0; axis < 3; axis++) {
          low[axis] = Math.min(low[axis]!, labs[at + axis]!);
          high[axis] = Math.max(high[axis]!, labs[at + axis]!);
        }
      }
      if (!count) return;
      let axis = 0;
      for (let i = 1; i < 3; i++) if (high[i]! - low[i]! > high[axis]! - low[axis]!) axis = i;
      sortAxis(candidates.subarray(0, count), labs, axis);
      const id = candidates[count >> 1]!, at = id * 3;
      used[id] = 1;
      // Two indented lines, plus labels; reserve before constructing strings.
      const rowBytes = (depth * 8 + 192) * 5 + 128;
      retainedBytes += rowBytes;
      budget.allocateMemory(rowBytes);
      const indent = " ".repeat(Math.max(1, depth * 4));
      const label = `${"[  "[axis]}${labs[at]}${"][ "[axis]}${labs[at + 1]}${" ]["[axis]}${labs[at + 2]}${"  ]"[axis]}`;
      const color = (palette[id]! & 0xffffff).toString(16).padStart(6, "0").toUpperCase();
      append(`${indent}node${id} [label="${label}" fillcolor="#${color}" fontcolor="#${labs[at]! > 32767 ? "000000" : "FFFFFF"}"]\n`);
      if (parent >= 0) append(`${indent}node${parent} -> node${id}\n`);
      const left = [...max], right = [...min];
      left[axis] = labs[at + axis]!;
      right[axis] = Math.min(labs[at + axis]! + 1, 65535);
      await visit(min, left, id, depth + 1);
      if (right[axis]! <= max[axis]!) await visit(right, max, id, depth + 1);
    };
    await visit([-65535, -65535, -65535], [65535, 65535, 65535], -1, 0);
    append("}\n");
    signal?.throwIfAborted(); budget.checkCpu();
    await writeReport(file, rows.join(""));
  } finally { budget.releaseMemory(retainedBytes); }
}

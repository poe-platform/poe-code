import type { AxisMetadata } from "@poe-code/spreadsheet-ast";
import { styleRecord } from "./xlsx-write-styles.js";

/** Split geometry runs only at formatting boundaries, including styled gaps. */
export async function* axisStyleRegions(
  axes: AsyncIterable<AxisMetadata>, regions: readonly AxisMetadata[], charge: (amount?: number) => void
): AsyncGenerator<AxisMetadata> {
  const boundaries: { position: number; region: number; start: boolean }[] = [];
  for (let region = 0; region < regions.length; region++) {
    charge();
    const run = regions[region]!;
    boundaries.push({ position: run.index, region, start: true },
      { position: run.index + (run.repetitions ?? 1), region, start: false });
  }
  boundaries.sort((a, b) => { charge(); return a.position - b.position; });
  // Leaves retain input order; each parent holds the first active region below it.
  // Updating a boundary costs O(log regions), and the root supplies each lookup.
  const leaves = Math.max(1, regions.length);
  charge(leaves * 2);
  const active = Array<number>(leaves * 2).fill(Infinity);
  const cursor = axes[Symbol.asyncIterator]();
  let point = 0, position = 0;
  try {
    let next = await cursor.next();
    while (!next.done || point < boundaries.length) {
      charge();
      while (point < boundaries.length && boundaries[point]!.position <= position) {
        charge();
        const boundary = boundaries[point++]!;
        let node = leaves + boundary.region;
        active[node] = boundary.start ? boundary.region : Infinity;
        while (node > 1) {
          charge(); node = Math.floor(node / 2);
          active[node] = Math.min(active[node * 2]!, active[node * 2 + 1]!);
        }
      }
      const axis = !next.done && next.value.index <= position ? next.value : undefined;
      const end = Math.min(axis ? axis.index + (axis.repetitions ?? 1) : next.done ? Infinity : next.value.index,
        boundaries[point]?.position ?? Infinity);
      if (end > position) {
        const region = regions[active[1]!];
        if (axis || region) yield { ...axis, index: position, repetitions: end - position,
          ...(!styleRecord(axis?.style) && region?.style ? { style: { ...axis?.style, ...region.style } } : {}) };
      }
      position = end;
      if (axis && position === axis.index + (axis.repetitions ?? 1)) next = await cursor.next();
    }
  } finally { await cursor.return?.(); }
}

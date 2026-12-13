import type { AxisMetadata } from "@poe-code/spreadsheet-ast";
import { styleRecord } from "./xlsx-write-styles.js";

/** Split geometry runs only at formatting boundaries, including styled gaps. */
export async function* axisStyleRegions(
  axes: AsyncIterable<AxisMetadata>, regions: readonly AxisMetadata[], charge: (amount?: number) => void
): AsyncGenerator<AxisMetadata> {
  const boundaries = new Set<number>();
  for (const region of regions) {
    charge(); boundaries.add(region.index); boundaries.add(region.index + (region.repetitions ?? 1));
  }
  const points = [...boundaries].sort((a, b) => a - b);
  const cursor = axes[Symbol.asyncIterator]();
  let point = 0, position = 0;
  try {
    let next = await cursor.next();
    while (!next.done || point < points.length) {
      charge();
      const axis = !next.done && next.value.index <= position ? next.value : undefined;
      const end = Math.min(axis ? axis.index + (axis.repetitions ?? 1) : next.done ? Infinity : next.value.index,
        points[point] ?? Infinity);
      if (end > position) {
        const region = regions.find(region => {
          charge(); return region.index <= position && region.index + (region.repetitions ?? 1) > position;
        });
        if (axis || region) yield { ...axis, index: position, repetitions: end - position,
          ...(!styleRecord(axis?.style) && region?.style ? { style: { ...axis?.style, ...region.style } } : {}) };
      }
      position = end;
      if (axis && position === axis.index + (axis.repetitions ?? 1)) next = await cursor.next();
      if (position === points[point]) point++;
    }
  } finally { await cursor.return?.(); }
}

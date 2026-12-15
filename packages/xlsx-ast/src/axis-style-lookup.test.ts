import { expect, it, vi } from "vitest";
import type { AxisMetadata } from "@poe-code/spreadsheet-ast";
import { axisStyleRegions } from "./axis-style-regions.js";

async function* axes(values: readonly AxisMetadata[]) { yield* values; }
async function collect(values: AsyncIterable<AxisMetadata>) {
  const result: AxisMetadata[] = [];
  for await (const value of values) result.push(value);
  return result;
}
const style = (format: string) => ({ gnumeric: { name: "Style", attributes: { Format: format }, children: [] } });

it.each(["ascending", "descending", "interleaved"])("bounds work for 10,000 disjoint regions in %s order", async order => {
  const expected = Array.from({ length: 10000 }, (_, index) => Object.freeze({ index: index * 2, repetitions: 1, style: style(index % 2 ? "0.00" : "0.000") }));
  const regions = order === "descending" ? [...expected].reverse()
    : order === "interleaved" ? [...expected.filter((_, i) => i % 2), ...expected.filter((_, i) => !(i % 2))] : expected;
  Object.freeze(regions);
  let work = 0;
  const result = await collect(axisStyleRegions(axes([]), regions, (amount = 1) => {
    work += amount;
    if (work > 1000000) throw new Error("axis work exhausted");
  }));
  expect(result).toEqual(expected);
});

it("bounds work while revealing successively shadowed regions", async () => {
  const regions = Array.from({ length: 10000 }, (_, index) => ({ index: 0, repetitions: index + 1, style: style(String(index)) }));
  let work = 0;
  const result = await collect(axisStyleRegions(axes([]), regions, (amount = 1) => {
    work += amount;
    if (work > 1000000) throw new Error("axis work exhausted");
  }));
  expect(result).toEqual(regions.map((region, index) => ({ ...region, index, repetitions: 1 })));
});

it("preserves geometry when no regions exist", async () => {
  const geometry = [{ index: 4, repetitions: 100000, sizePoints: 18 }];
  expect(await collect(axisStyleRegions(axes(geometry), [], () => {}))).toEqual(geometry);
  expect(await collect(axisStyleRegions(axes([]), [], () => {}))).toEqual([]);
});

it("preserves first-match overlaps, geometry, existing styles, gaps and sparse spans", async () => {
  const first = style("0.000"), second = style("0.00"), explicit = style("0%");
  const result = await collect(axisStyleRegions(axes([
    { index: 1, repetitions: 5, sizePoints: 18, hidden: true, style: { retained: true } },
    { index: 6, repetitions: 2, sizePoints: 24, style: explicit },
    { index: 12, repetitions: 2, sizePoints: 30 },
    { index: 1000000, repetitions: 2, sizePoints: 40 }
  ]), [
    { index: 4, repetitions: 3, style: first },
    { index: 2, repetitions: 8, style: second },
    { index: 2, repetitions: 2, style: style("ignored") },
    { index: 20, repetitions: 100000, style: first }
  ], () => {}));
  expect(result).toEqual([
    { index: 1, repetitions: 1, sizePoints: 18, hidden: true, style: { retained: true } },
    { index: 2, repetitions: 2, sizePoints: 18, hidden: true, style: { retained: true, ...second } },
    { index: 4, repetitions: 2, sizePoints: 18, hidden: true, style: { retained: true, ...first } },
    { index: 6, repetitions: 1, sizePoints: 24, style: explicit },
    { index: 7, repetitions: 1, sizePoints: 24, style: explicit },
    { index: 8, repetitions: 2, style: second },
    { index: 12, repetitions: 2, sizePoints: 30 },
    { index: 20, repetitions: 100000, style: first },
    { index: 1000000, repetitions: 2, sizePoints: 40 }
  ]);
});

it("lets an earlier region without a style mask later formatting", async () => {
  expect(await collect(axisStyleRegions(axes([]), [
    { index: 1, repetitions: 2 }, { index: 0, repetitions: 4, style: style("0.00") }
  ], () => {}))).toEqual([
    { index: 0, repetitions: 1, style: style("0.00") },
    { index: 1, repetitions: 2 },
    { index: 3, repetitions: 1, style: style("0.00") }
  ]);
});

it.each(["complete", "return", "charge", "next"])("closes the geometry iterator on %s", async mode => {
  const reason = new Error("stopped");
  let stopped = false;
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  const cursor = { next: vi.fn<() => Promise<IteratorResult<AxisMetadata>>>(async () => {
    if (mode === "next" && stopped) throw reason;
    return { done: false as const, value: { index: stopped ? 2 : 0 } };
  }), return: close };
  const output = axisStyleRegions({ [Symbol.asyncIterator]: () => cursor }, [
    { index: 0, repetitions: 4, style: style("0.00") }
  ], () => { if (mode === "charge" && stopped) throw reason; });
  await output.next();
  stopped = true;
  if (mode === "charge" || mode === "next") await expect(output.next()).rejects.toBe(reason);
  else if (mode === "return") await output.return(undefined);
  else {
    cursor.next.mockResolvedValue({ done: true, value: undefined });
    await collect(output);
  }
  expect(close).toHaveBeenCalledOnce();
});

import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshBounds, meshVolume } from "./index.js";
import { CffFont } from "./cff.js";
import { GeometryBudget } from "./geometry-budget.js";
import cff1 from "./cff-fixture.json" with { type: "json" };
import cff2 from "./cff2-fixture.json" with { type: "json" };
import variable from "./cff2-variable-fixtures.json" with { type: "json" };
import native from "./cff2.native.json" with { type: "json" };

test("renders CFF2 default outlines and metrics like the equivalent CFF1 font", async () => {
  const source = 'use <fixture.otf> echo(textmetrics("AB",font="SCAD CFF Fixture",size=10));linear_extrude(2)text("AB",font="SCAD CFF Fixture",size=10,$fn=32);';
  const results = [];
  for (const fixture of [cff1, cff2]) {
    const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
    const evaluated = await evaluateScad(source, { readFile: async () => bytes });
    const geometry = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
    results.push({ geometry, echoes: evaluated.echoes, diagnostics: evaluated.diagnostics });
  }
  expect(results[1]).toEqual(results[0]);
});

test.each(native)("matches native CFF2 $operation font outlines", async row => {
  const fixture = row.operation === "static" ? cff2 : variable.fonts.find(font => font.name === row.operation)!;
  const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
  const evaluated = await evaluateScad(row.source, { readFile: async () => bytes });
  expect(evaluated.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected a text solid");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});

function u16(value: number): number[] { return [value >>> 8 & 255, value & 255]; }
function u32(value: number): number[] { return [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255]; }
function index(items: number[][]): number[] {
  if (!items.length) return u32(0);
  const offsets = [1];
  for (const item of items) offsets.push(offsets.at(-1)! + item.length);
  return [...u32(items.length), 2, ...offsets.flatMap(u16), ...items.flat()];
}
function numbers(...values: number[]): number[] { return values.flatMap(value => value >= -107 && value <= 107 ? [value + 139] : [28, ...u16(value)]); }
function store(regions: number[][]): number[] {
  const data = [...u16(1), ...u32(12), ...u16(1), ...u32(16 + regions.length * 6),
    ...u16(1), ...u16(regions.length), ...regions.flatMap(region => region.flatMap(u16)),
    ...u16(0), ...u16(0), ...u16(regions.length), ...regions.flatMap((_, i) => u16(i))];
  return [...u16(data.length), ...data];
}
function table(code: number[], globals: number[][] = [], variations: number[] = []): Uint8Array {
  const global = index(globals), glyphs = index([code]), fonts = index([[139, 139, 18]]);
  const topLength = variations.length ? 19 : 13, charsOffset = 5 + topLength + global.length;
  const top = [29, ...u32(charsOffset), 17, 29, ...u32(charsOffset + glyphs.length), 12, 36];
  if (variations.length) top.push(29, ...u32(charsOffset + glyphs.length + fonts.length), 24);
  return Uint8Array.from([2, 0, 5, ...u16(topLength), ...top, ...global, ...glyphs, ...fonts, ...variations]);
}
function finish<T>(generator: Generator<void, T>): T {
  for (;;) { const step = generator.next(); if (step.done) return step.value; }
}

test("returns implicitly from CFF2 global subroutines and closes the final contour", () => {
  const font = new CffFont(table([...numbers(0, 0), 21, ...numbers(-107), 29, ...numbers(-10, 0), 5], [[...numbers(10, 0, 0, 10), 5]]), 1, 1000);
  expect(finish(font.outline(0, new GeometryBudget({}))).map(contour => contour.map(({ x, y }) => [x, y])))
    .toEqual([[[0, 0], [10, 0], [10, 10], [0, 10]]]);
});

test.each([
  { regions: [[0, 0, 0], [0, 16384, 16384]] },
  { regions: [[100, 0, 0], [-16384, -8192, 0]] }
])("blends default values with independent region scalars: $regions", ({ regions }) => {
  const font = new CffFont(table([...numbers(0), 15, ...numbers(10, 20, 3, 100, 4, 200, 2), 16, 21, ...numbers(5, 0), 5], [], store(regions)), 1, 1000);
  const points = finish(font.outline(0, new GeometryBudget({})))[0]!;
  expect(points.map(({ x, y }) => [x, y])).toEqual([[13, 24], [18, 24]]);
});

test("accepts the CFF2 operand stack beyond the CFF1 limit", () => {
  const code = [...numbers(0, 0), 21, ...numbers(...Array.from({ length: 512 }, (_, i) => i % 2 ? 0 : 1)), 5];
  const points = finish(new CffFont(table(code), 1, 1000).outline(0, new GeometryBudget({})))[0]!;
  expect(points).toHaveLength(257);
  expect(points.at(-1)).toMatchObject({ x: 256, y: 0 });
});

test("selects CFF2 font dictionaries through format 4 and returns from local subroutines", () => {
  const glyphs = index([[], [...numbers(0, 0), 21, ...numbers(-107), 10, ...numbers(0, 10), 5]]);
  const dictionary = (offset: number): number[] => [29, ...u32(6), 29, ...u32(offset), 18];
  const charsOffset = 29, fontsOffset = charsOffset + glyphs.length;
  const privateOffset = fontsOffset + index([[139, 139, 18], dictionary(0)]).length;
  const subroutines = [...[29, ...u32(6), 19], ...index([[...numbers(10, 0), 5]])];
  const selectionOffset = privateOffset + subroutines.length;
  const top = [29, ...u32(charsOffset), 17, 29, ...u32(fontsOffset), 12, 36, 29, ...u32(selectionOffset), 12, 37];
  const bytes = Uint8Array.from([2, 0, 5, 0, 20, ...top, ...index([]), ...glyphs,
    ...index([[139, 139, 18], dictionary(privateOffset)]), ...subroutines,
    4, ...u32(2), ...u32(0), ...u16(0), ...u32(1), ...u16(1), ...u32(2)]);
  const font = new CffFont(bytes, 2, 1000);
  expect(finish(font.outline(0, new GeometryBudget({})))).toEqual([]);
  expect(finish(font.outline(1, new GeometryBudget({})))[0]!.map(({ x, y }) => [x, y])).toEqual([[0, 0], [10, 0], [10, 10]]);
  bytes[bytes.length - 1] = 3;
  expect(() => new CffFont(bytes, 2, 1000)).toThrow("invalid CFF selection boundary");
});

test.each([
  { code: [...numbers(1, 2, 3), 21], message: "invalid CFF drawing operands" },
  { code: [14], message: "CFF2 does not use endchar" },
  { code: [11], message: "CFF2 does not use return" },
  { code: [...numbers(1), 15], message: "invalid CFF2 variation index" },
  { code: [...numbers(10, 1), 16], message: "invalid CFF2 blend operands" },
  { code: [...numbers(...new Array<number>(514).fill(0))], message: "invalid CFF operand stack" }
])("rejects malformed CFF2 programs: $message", ({ code, message }) => {
  expect(() => finish(new CffFont(table(code), 1, 1000).outline(0, new GeometryBudget({})))).toThrow(message);
});

test("bounds CFF2 blending work and preserves cancellation", () => {
  const code = [...numbers(10, 20, 3, 4, 2), 16, 21];
  const font = new CffFont(table(code, [], store([[0, 0, 0]])), 1, 1000);
  expect(() => finish(font.outline(0, new GeometryBudget({ maxOperations: 8 })))).toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("stop font decoding"); controller.abort(reason);
  expect(() => finish(font.outline(0, { step: () => { controller.signal.throwIfAborted(); return false; }, allocate: () => {} }))).toThrow(reason);
});

test("rejects CFF2 variation records outside their declared storage", () => {
  const variations = store([[0, 0, 0]]); variations[1] = 8;
  expect(() => new CffFont(table([], [], variations), 1, 1000)).toThrow(RangeError);
});

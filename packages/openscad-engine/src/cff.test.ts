import { expect, test } from "vitest";
import { CffFont } from "./cff.js";
import { GeometryBudget } from "./geometry-budget.js";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry, meshBounds, meshVolume } from "./index.js";
import winding from "./cff-winding.native.json" with { type: "json" };
import fixture from "./cff-fixture.json" with { type: "json" };

const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));

test.each([
  ["A", 67.5158179, 7.6389],
  ["B", 90.8449742206, 6.69445],
  ["AB", 158.3600579, 15.0277],
  ["BA", 158.3607921206, 15.9722]
] as const)("extrudes native-compatible CFF outlines for %s", async (letters, volume, right) => {
  const source = `use <fixture.otf> linear_extrude(2)text("${letters}",font="SCAD CFF Fixture",size=10,$fn=32);`;
  const evaluated = await evaluateScad(source, { readFile: async () => bytes });
  expect(evaluated.diagnostics).toEqual([]);
  const result = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Compact recorded output from native OpenSCAD; the font contains only
  // synthetic test outlines, including a cubic curve and empty glyphs.
  expect(Math.abs(meshVolume(result) - volume) / volume).toBeLessThan(1e-5);
  const bounds = meshBounds(result);
  expect(bounds.min).toEqual([0.6944, 0, 0]);
  expect(bounds.max[0]).toBeCloseTo(right, 3);
  expect(bounds.max[1]).toBeCloseTo(9.7222, 4);
  expect(bounds.max[2]).toBe(2);
});

test("measures CFF control bounds and advances using the same supplied font", async () => {
  const result = await evaluateScad('use <fixture.otf> m=textmetrics("AB",font="SCAD CFF Fixture",size=10);cube([m.position,m.advance]);', { readFile: async () => bytes });
  expect(result.diagnostics).toEqual([]);
  const metrics = result.scene[0]!.parameters.size as number[][];
  expect(metrics[0]![0]).toBeCloseTo(0.6912, 4);
  expect(metrics[1]![0]).toBeCloseTo(16.6666, 4);
});

// Construct tiny CFF tables from the public Type 2 operator encoding. These
// exercise the interpreter independently of SFNT loading and tessellation.
function index(items: number[][]): number[] {
  if (!items.length) return [0, 0];
  const offsets = [1];
  for (const item of items) offsets.push(offsets.at(-1)! + item.length);
  return [items.length >>> 8, items.length & 255, 2, ...offsets.flatMap(n => [n >>> 8, n & 255]), ...items.flat()];
}
function integer(value: number): number[] { return [29, value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255]; }
function number(value: number): number[] { return value >= -107 && value <= 107 ? [value + 139] : [28, value >> 8 & 255, value & 255]; }
function program(...values: (number | number[])[]): number[] { return values.flatMap(value => typeof value === "number" ? number(value) : value); }
function table(code: number[], local: number[][] = [], global: number[][] = []): Uint8Array {
  const header = [1, 0, 4, 4, ...index([[65]])], globals = index(global);
  const top = (offset: number, privateOffset: number): number[] => index([[...integer(offset), 17, ...integer(6), ...integer(privateOffset), 18]]);
  const offset = header.length + top(0, 0).length + 2 + globals.length, chars = index([code]);
  return Uint8Array.from([...header, ...top(offset, offset + chars.length), 0, 0, ...globals, ...chars, ...integer(6), 19, ...index(local)]);
}
function finish<T>(execution: Generator<void, T>): T {
  for (;;) { const step = execution.next(); if (step.done) return step.value; }
}

test.each([
  { name: "rrcurveto", code: program(1, 2, 3, 4, 5, 6, [8]), points: [[1, 2], [4, 6], [9, 12]] },
  { name: "vvcurveto", code: program(1, 2, 3, 4, 5, [26]), points: [[1, 2], [4, 6], [4, 11]] },
  { name: "hhcurveto", code: program(1, 2, 3, 4, 5, [27]), points: [[2, 1], [5, 5], [10, 5]] },
  { name: "hvcurveto", code: program(1, 2, 3, 4, 5, [31]), points: [[1, 0], [3, 3], [8, 7]] },
  { name: "vhcurveto", code: program(1, 2, 3, 4, 5, [30]), points: [[0, 1], [2, 4], [6, 9]] },
  { name: "rcurveline", code: program(1, 2, 3, 4, 5, 6, 7, 8, [24]), points: [[1, 2], [4, 6], [9, 12], [16, 20]] },
  { name: "rlinecurve", code: program(1, 2, 3, 4, 5, 6, 7, 8, [25]), points: [[1, 2], [4, 6], [9, 12], [16, 20]] },
  { name: "hflex", code: program(1, 2, 3, 4, 5, 6, 7, [12, 34]), points: [[1, 0], [3, 3], [7, 3], [12, 3], [18, 0], [25, 0]] },
  { name: "flex", code: program(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 50, [12, 35]), points: [[1, 2], [4, 6], [9, 12], [16, 20], [25, 30], [36, 42]] },
  { name: "hflex1", code: program(1, 2, 3, 4, 5, 6, 7, 8, 9, [12, 36]), points: [[1, 2], [4, 6], [9, 6], [15, 6], [22, 14], [31, 0]] },
  { name: "flex1", code: program(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, [12, 37]), points: [[1, 2], [4, 6], [9, 12], [16, 20], [25, 30], [0, 41]] },
])("decodes $name cubic control points", ({ code, points }) => {
  const font = new CffFont(table(program(0, 0, [21], code, [14])), 1, 1000);
  const result = finish(font.outline(0, new GeometryBudget({})));
  expect(result[0]!.slice(1).map(({ x, y }) => [x, y])).toEqual(points);
});

test("shares operand state through local and global subroutines and skips masks", () => {
  const local = program(20, [6], -107, [29, 11]);
  const global = program(30, [7, 11]);
  const code = program(600, 0, 10, [1, 19, 128], 0, 0, [21], -107, [10, 14]);
  const result = finish(new CffFont(table(code, [local], [global]), 1, 1000).outline(0, new GeometryBudget({})));
  expect(result).toEqual([[{ x: 0, y: 0, on: true }, { x: 20, y: 0, on: true }, { x: 20, y: 30, on: true }]]);
});

test.each([
  { code: [28], error: /bounds|offset/i },
  { code: program(0, 0, [21], 10, [5, 14]), error: /path operands/ },
  { code: program(-107, [10, 14]), error: /subroutine index/ },
  { code: program(...Array<number>(49).fill(0)), error: /operand stack/ },
  { code: program(0, 0, [21], [12, 10, 14]), error: /underflow/ },
  { code: program(0, 0, [21], 1, 0, [12, 12, 14]), error: /operand stack/ },
  { code: program(0, 10, [1, 19]), error: /hint mask/ },
  { code: program(0, 0, [21], 1, 33, [12, 20, 14]), error: /transient index/ },
])("rejects malformed charstrings $code", ({ code, error }) => {
  expect(() => finish(new CffFont(table(code), 1, 1000).outline(0, new GeometryBudget({})))).toThrow(error);
});

test("bounds recursive charstrings, decoded points and operation work", () => {
  const recursive = new CffFont(table(program(-107, [10, 14]), [program(-107, [10, 11])]), 1, 1000);
  expect(() => finish(recursive.outline(0, new GeometryBudget({})))).toThrow("depth limit");
  const font = new CffFont(table(program(0, 0, [21], 20, 20, [5, 14])), 1, 1000);
  expect(() => finish(font.outline(0, new GeometryBudget({ maxVertices: 1 })))).toThrow("vertex limit");
  expect(() => finish(font.outline(0, new GeometryBudget({ maxOperations: 1 })))).toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("cancel font");
  const budget = new GeometryBudget({ signal: controller.signal }); controller.abort(reason);
  expect(() => finish(font.outline(0, budget))).toThrow(reason);
});

test("charges CFF outline measurement to evaluator limits", async () => {
  const source = 'use <fixture.otf> echo(textmetrics("BBBBBBBBBBBBBBBB",font="SCAD CFF Fixture"));';
  await expect(evaluateScad(source, { readFile: async () => bytes, maxValues: 40 })).rejects.toThrow("value limit");
  await expect(evaluateScad(source, { readFile: async () => bytes, maxSteps: 40 })).rejects.toThrow("step limit");
});

function cidTable(format: 0 | 3): Uint8Array {
  const header = [1, 0, 4, 4, ...index([[65]])];
  const top = (chars: number, arrays: number, selection: number): number[] => index([[
    ...integer(0), ...integer(0), ...integer(0), 12, 30,
    ...integer(chars), 17, ...integer(arrays), 12, 36, ...integer(selection), 12, 37
  ]]);
  const chars = index([program(0, 0, [21], -107, [10, 14])]);
  const dictionaries = (offset: number): number[] => index([[...integer(6), ...integer(offset), 18]]);
  const selection = format === 0 ? [0, 0] : [3, 0, 1, 0, 0, 0, 0, 1];
  const charOffset = header.length + top(0, 0, 0).length + 4, arrayOffset = charOffset + chars.length, selectionOffset = arrayOffset + dictionaries(0).length;
  return Uint8Array.from([...header, ...top(charOffset, arrayOffset, selectionOffset), 0, 0, 0, 0,
    ...chars, ...dictionaries(selectionOffset + selection.length), ...selection, ...integer(6), 19, ...index([program(20, 30, [5, 11])])]);
}

test.each([0, 3] as const)("selects CID local subroutines with FDSelect format %s", format => {
  const result = finish(new CffFont(cidTable(format), 1, 1000).outline(0, new GeometryBudget({})));
  expect(result[0]).toEqual([{ x: 0, y: 0, on: true }, { x: 20, y: 30, on: true }]);
});

test.each([
  { code: program(0, 0, [21], 20, 30, [5]), error: "unterminated" },
  { code: [11], error: "return outside" },
])("rejects unterminated top-level programs $code", ({ code, error }) => {
  expect(() => finish(new CffFont(table(code), 1, 1000).outline(0, new GeometryBudget({})))).toThrow(error);
});

test("rejects truncated or escaping INDEX ranges", () => {
  const valid = table(program(0, 0, [21, 14]));
  for (let length = 0; length < valid.length; length++) {
    expect(() => new CffFont(valid.subarray(0, length), 1, 1000)).toThrow();
  }
  const invalid = valid.slice(); invalid[6] = 5;
  expect(() => new CffFont(invalid, 1, 1000)).toThrow("offset size");
  expect(() => new CffFont(valid, 2, 1000)).toThrow("glyph count");
});

test.each(winding)("preserves native glyph winding for $letters at spacing $spacing", async row => {
  const evaluated = await evaluateScad(`use <fixture.otf> linear_extrude(2)text("${row.letters}",font="SCAD CFF Fixture",spacing=${row.spacing},$fn=32);`, { readFile: async () => bytes });
  const solid = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (solid?.dimension !== 3) throw new Error("Expected extruded text");
  expect(Math.abs(meshVolume(solid) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(solid);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 3);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 3);
  }
});

function compositeTable(programs: number[][], charset: number | number[], matrix?: number[]): Uint8Array {
  const header = [1, 0, 4, 4, ...index([[65]])];
  const top = (chars: number, names: number): number[] => index([[
    ...integer(chars), 17, ...integer(names), 15,
    ...(matrix ? [...matrix.flatMap(integer), 12, 7] : [])
  ]]);
  const chars = index(programs), charOffset = header.length + top(0, 0).length + 4;
  return Uint8Array.from([...header, ...top(charOffset, typeof charset === "number" ? charset : charOffset + chars.length), 0, 0, 0, 0, ...chars, ...(typeof charset === "number" ? [] : charset)]);
}
const compositeBase = program(0, 0, [21], 10, 0, 0, 10, -10, 0, [5, 14]);
const compositeAccent = program(0, 0, [21], 2, 0, 0, 2, [5, 14]);
const compositePoints = [
  [[0,0],[10,0],[10,10],[0,10]],
  [[5,20],[7,20],[7,22]]
];

test.each([0, 1, 2])("resolves composite glyph names through CFF charset format %s", format => {
  const charset = format === 0 ? [0, 0, 34, 0, 35, 0, 36] : format === 1 ? [1, 0, 34, 2] : [2, 0, 34, 0, 2];
  const font = new CffFont(compositeTable([[14], compositeBase, compositeAccent, program(5, 20, 65, 66, [14])], charset), 4, 1000);
  expect(finish(font.outline(3, new GeometryBudget({}))).map(c => c.map(p => [p.x,p.y]))).toEqual(compositePoints);
});

test.each([
  [0, 34, 35, 65, 66],
  [1, 12, 13, 44, 45],
  [2, 8, 9, 44, 45]
])("resolves StandardEncoding composites in predefined charset %s", (charset, base, accent, baseCode, accentCode) => {
  const programs = Array.from({ length: accent! + 2 }, () => [14]);
  programs[base!] = compositeBase; programs[accent!] = compositeAccent;
  programs[accent! + 1] = program(5, 20, baseCode!, accentCode!, [14]);
  const font = new CffFont(compositeTable(programs, charset!), programs.length, 1000);
  expect(finish(font.outline(accent! + 1, new GeometryBudget({}))).map(c => c.map(p => [p.x,p.y]))).toEqual(compositePoints);
});

test("transforms composite offsets and outlines through the font matrix once", () => {
  const bytes = compositeTable([[14], compositeBase, compositeAccent, program(5, 20, 65, 66, [14])], [1,0,34,2], [2,0,0,3,5,7]);
  const points = finish(new CffFont(bytes, 4, 1).outline(3, new GeometryBudget({}))).map(c => c.map(p => [p.x,p.y]));
  expect(points).toEqual(compositePoints.map(c => c.map(([x,y]) => [2*x!+5,3*y!+7])));
});

test("bounds recursive composites, validates character references and charges output", () => {
  const cyclic = new CffFont(compositeTable([[14], program(0,0,65,66,[14]), compositeAccent], [1,0,34,1]), 3, 1000);
  expect(() => finish(cyclic.outline(1, new GeometryBudget({})))).toThrow("composite depth limit");
  for (const [code,error] of [[256,"character code"],[97,"missing from charset"]] as const) {
    const font = new CffFont(compositeTable([[14],compositeBase,compositeAccent,program(5,20,code,66,[14])], [1,0,34,2]), 4, 1000);
    expect(() => finish(font.outline(3, new GeometryBudget({})))).toThrow(error);
  }
  const font = new CffFont(compositeTable([[14],compositeBase,compositeAccent,program(5,20,65,66,[14])], [1,0,34,2]), 4, 1000);
  expect(() => finish(font.outline(3,new GeometryBudget({maxVertices:5})))).toThrow("vertex limit");
  expect(() => finish(font.outline(3,new GeometryBudget({maxOperations:20})))).toThrow("operation limit");
  const reason = new Error("stop composite"); let steps = 0;
  expect(() => finish(font.outline(3, { step: () => { if (++steps === 20) throw reason; return true; }, allocate: () => {} }))).toThrow(reason);
});

import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import { GeometryBudget } from "./geometry-budget.js";
import reference from "./cff-instances.native.json" with { type: "json" };

const bytes = Uint8Array.from(atob(reference.base64), character => character.charCodeAt(0));

test.each(reference.native)("renders named CFF2 instances: $font $direction", async row => {
  const evaluation = await evaluateScad(`use <font.otf> $fn=12;
    echo(fontmetrics(font=${JSON.stringify(row.font)},size=10));
    m=textmetrics(${row.parameters});echo([m.position,m.size,m.advance,m.offset,m.ascent,m.descent]);
    linear_extrude(2)text(${row.parameters});`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes[0]!.text).toEqual(row.echoes[0]);
  const actual = (JSON.parse(evaluation.echoes[1]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = (JSON.parse(row.echoes[1]!.slice(6)) as (number | number[])[]).flat();
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThan(0.0003));
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected CFF2 text solid");
  expect(Math.abs(meshVolume(mesh) / row.geometry.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2])
    expect(Math.abs(bounds[edge][axis]! - row.geometry.bounds[edge][axis]!)).toBeLessThan(2e-5 * Math.max(1, Math.abs(row.geometry.bounds[edge][axis]!)));
});

test.each(["format", "entry", "count", "outer", "axes", "region"])("rejects malformed CFF2 advance variations: %s", field => {
  const broken = bytes.slice(), view = new DataView(broken.buffer);
  let table = 0;
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...broken.subarray(record, record + 4)) === "HVAR") table = view.getUint32(record + 8);
  }
  const map = table + view.getUint32(table + 8), store = table + view.getUint32(table + 4);
  const regions = store + view.getUint32(store + 2);
  if (field === "format") view.setUint8(map, 2);
  else if (field === "entry") view.setUint8(map + 1, 0xff);
  else if (field === "count") view.setUint16(map + 2, 0xffff);
  else if (field === "outer") view.setUint16(store + 6, 0);
  else if (field === "axes") view.setUint16(regions, 0xffff);
  else for (let i = 0; i < view.getUint16(store + 6); i++) {
    const data = store + view.getUint32(store + 8 + i * 4);
    if (view.getUint16(data + 4)) view.setUint16(data + 6, 0xffff);
  }
  const font = new OpenTypeFont(broken, 6);
  const run = font.position([{ id: font.glyphId(65), x: 0, y: 0, advanceX: 0, advanceY: 0 }], () => false, () => {});
  expect(() => { while (!run.next().done) { /* Drain bounded layout. */ } }).toThrow("font variation");
});

test("charges CFF2 variation work and recovers after interrupted positioning and outlines", () => {
  const font = new OpenTypeFont(bytes, 6), id = font.glyphId(65);
  const glyphs = () => [{ id, x: 0, y: 0, advanceX: 0, advanceY: 0 }];
  const complete = font.position(glyphs(), () => true, () => {});
  let ticks = 0;
  while (!complete.next().done) ticks++;
  expect(ticks).toBeGreaterThan(5);
  for (const stop of [2, ticks - 1]) {
    const reason = new Error("CFF2 positioning budget"); let count = 0;
    const run = font.position(glyphs(), () => { if (++count === stop) throw reason; return true; }, () => {});
    expect(() => { while (!run.next().done) { /* Drain bounded layout. */ } }).toThrow(reason);
  }
  for (const options of [{ maxOperations: 10 }, { maxVertices: 0 }]) {
    const run = font.outline(id, new GeometryBudget(options));
    expect(() => { while (!run.next().done) { /* Drain bounded outline. */ } }).toThrow("limit exceeded");
  }
  const run = font.outline(id, new GeometryBudget({}));
  let result;
  do { result = run.next(); } while (!result.done);
  expect(result.value.flat().length).toBeGreaterThan(10);
});

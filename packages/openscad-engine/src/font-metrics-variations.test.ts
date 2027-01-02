import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import reference from "./font-metrics-variations.native.json" with { type: "json" };

for (const font of reference.fonts) test.each(font.native)(`${font.kind} varies line metrics at $style $direction`, async row => {
  const bytes = Uint8Array.from(atob(font.base64), character => character.charCodeAt(0));
  const evaluation = await evaluateScad(`use <font.otf> $fn=12;
    echo(fontmetrics(font=${JSON.stringify(font.family + ":style=" + row.style)}));
    m=textmetrics(${row.parameters});echo([m.position,m.size,m.advance,m.offset,m.ascent,m.descent]);
    linear_extrude(2)text(${row.parameters});`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes[0]!.text).toEqual(row.echoes[0]);
  const actual = (JSON.parse(evaluation.echoes[1]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = (JSON.parse(row.echoes[1]!.slice(6)) as (number | number[])[]).flat();
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThan(0.0003));
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected varied font solid");
  expect(Math.abs(meshVolume(mesh) / row.geometry.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2])
    expect(Math.abs(bounds[edge][axis]! - row.geometry.bounds[edge][axis]!)).toBeLessThan(0.0003);
});

test.each(["version", "record size", "count", "axes", "index"])("rejects malformed font metric variations: %s", field => {
  const bytes = Uint8Array.from(atob(reference.fonts[0]!.base64), character => character.charCodeAt(0)), view = new DataView(bytes.buffer);
  let table = 0;
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) === "MVAR") table = view.getUint32(record + 8);
  }
  if (field === "version") view.setUint32(table, 0x20000);
  else if (field === "record size") view.setUint16(table + 6, 7);
  else if (field === "count") view.setUint16(table + 8, 0xffff);
  else if (field === "index") view.setUint16(table + 16, 0xffff);
  else {
    const store = table + view.getUint16(table + 10), regions = store + view.getUint32(store + 2);
    view.setUint16(regions, 0xffff);
  }
  const run = new OpenTypeFont(bytes, 6).metrics(() => false);
  expect(() => { while (!run.next().done) { /* Drain bounded metrics. */ } }).toThrow();
});

test("yields during global metric interpolation and preserves cancellation", () => {
  const bytes = Uint8Array.from(atob(reference.fonts[0]!.base64), character => character.charCodeAt(0));
  const font = new OpenTypeFont(bytes, 7), reason = new Error("font metrics cancelled");
  let ticks = 0;
  const cancelled = font.metrics(() => { if (++ticks === 3) throw reason; return true; });
  expect(cancelled.next().done).toBe(false);
  expect(() => { while (!cancelled.next().done) { /* Drain bounded metrics. */ } }).toThrow(reason);
  const recovered = font.metrics(() => true);
  let result;
  do { result = recovered.next(); } while (!result.done);
  expect(result.value).toMatchObject({ ascent: 1100, descent: -376, interline: 1506 });
});

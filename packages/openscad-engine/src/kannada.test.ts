import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import { layoutText } from "./text-layout.js";
import reference from "./kannada.native.json" with { type: "json" };
for (const font of reference.fonts) test.each(font.native)(`${font.file} Kannada shaping for $text`, async row => {
  const bytes = Uint8Array.from(atob(font.base64), character => character.charCodeAt(0));
  const evaluation = await evaluateScad(`use <font.ttf> $fn=12;
    m=textmetrics(${row.parameters});echo([m.position,m.size,m.advance,m.offset,m.ascent,m.descent]);
    linear_extrude(2)text(${row.parameters});`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  const actual = (JSON.parse(evaluation.echoes[0]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = (JSON.parse(row.echo.slice(6)) as (number | number[])[]).flat();
  // Native echo output retains six significant decimal digits.
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(Math.max(0.0003, Math.abs(value) * 1e-5)));
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded Kannada text");
  expect(Math.abs(meshVolume(mesh) / row.geometry.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2])
    expect(Math.abs(bounds[edge][axis]! - row.geometry.bounds[edge][axis]!)).toBeLessThanOrEqual(Math.max(0.0003, Math.abs(row.geometry.bounds[edge][axis]!) * 1e-5));
});

test.each(["step", "allocate"] as const)("bounds Kannada %s work during shaping", field => {
  const fixture = reference.fonts[0]!, reason = new Error(`stop Kannada ${field}`);
  const font = new OpenTypeFont(Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0)));
  let operations = 0, values = 0;
  const execution = layoutText({ text: "ಕೈ ಕ್ಕಿ ೆೈ ".repeat(20), font: font.family, size: 12, spacing: 1,
    direction: "ltr", halign: "left", valign: "baseline", script: "knda", language: "kn" }, font,
  () => { if (field === "step" && ++operations > 2000) throw reason; return true; },
  count => { values += count; if (field === "allocate" && values > 4000) throw reason; });
  expect(execution.next().done).toBe(false);
  expect(() => { while (!execution.next().done) { /* Advance to the budget boundary. */ } }).toThrow(reason);
});

test("Kannada text metrics preserve asynchronous cancellation and recover", async () => {
  const fixture = reference.fonts[0]!, bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
  const controller = new AbortController(), reason = new Error("stop Kannada metrics");
  const source = `use <kannada.ttf> echo(textmetrics("${"ಕೈ ಕ್ಕಿ ".repeat(1024)}",font="Noto Sans Kannada"));`;
  const running = evaluateScad(source, { readFile: async () => bytes, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(running).rejects.toBe(reason);
  const sample = fixture.native.find(row => row.text === "ಕೈ")!;
  const recovered = await evaluateScad(`use <kannada.ttf> echo(textmetrics(${sample.parameters}).advance);`, { readFile: async () => bytes });
  expect(recovered.diagnostics).toEqual([]);
  expect(JSON.parse(recovered.echoes[0]!.text.slice(6))).toEqual(JSON.parse(sample.echo.slice(6))[2]);
});

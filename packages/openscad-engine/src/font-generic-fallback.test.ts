import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import native from "./font-generic-fallback.native.json" with { type: "json" };
import fixtures from "./supplied-font-selection-fixtures.json" with { type: "json" };

test.each(native.cases)("selects the generic fallback after explicit families: $font", async row => {
  const result = await evaluateScad(row.source);
  expect(result.diagnostics).toEqual([]);
  const expected = row.expected.trim().split("\n");
  expect(result.echoes[0]!.text).toBe(expected[0]);
  const advance = JSON.parse(result.echoes[1]!.text.slice(6)) as number[];
  const expectedAdvance = JSON.parse(expected[1]!.slice(6)) as number[];
  expectedAdvance.forEach((value, index) => expect(advance[index]).toBeCloseTo(value, 3));
});

test.each(["DejaVu Sans,Liberation Mono", "Cambria,DejaVu Sans"])("retains the supplied family for %s", async font => {
  const face = fixtures.fonts.find(font => font.family === "DejaVu Sans")!;
  const bytes = Uint8Array.from(atob(face.base64), c => c.charCodeAt(0));
  const result = await evaluateScad(`use <face.ttf> echo(fontmetrics(font=${JSON.stringify(font)}).font.family);`, {
    readFile: async () => bytes
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes[0]!.text).toBe('ECHO: "DejaVu Sans"');
});

test("the Korean stamp's serif fallback leaves unsupported glyphs blank", async () => {
  const result = await evaluateScad(`
    echo(textmetrics("정민주",font="NanumMyeongjo:style=Bold"));
    linear_extrude(1)text("정민주",font="NanumMyeongjo:style=Bold");
  `);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes[0]!.text).toBe("ECHO: { position : [0, 0], size : [0, 0], ascent : 0, descent : 0, offset : [0, 0], advance : [32.4096, 0] }");
  const expected = await evaluateScad('linear_extrude(1)text("정민주",font="Liberation Serif:style=Bold");');
  expect(await buildGeometry(result.scene)).toEqual(await buildGeometry(expected.scene));
});

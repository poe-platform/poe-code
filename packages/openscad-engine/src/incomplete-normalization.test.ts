import { expect, test, vi } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import { normalizeText } from "./text-normalization.js";
import fixtures from "./truetype-fixtures.json" with { type: "json" };

const fonts = new Map(fixtures.map(font => [font.name, Uint8Array.from(atob(font.base64), character => character.charCodeAt(0))]));

test.each([
  ["NimbusSans-Regular.otf", "Ạ", "Ạ"],
  ["NimbusSans-Regular.otf", "Ạ\u0301", "Ạ\u0301"],
  ["NimbusSans-Regular.otf", "ẹ", "ẹ"],
  ["NimbusSans-Regular.otf", "Å", "Å"],
  ["NimbusSans-Regular.otf", "Ω", "Ω"],
  ["NimbusSans-Regular.otf", "K", "K"],
  ["NimbusSans-Regular.otf", "Á", "Á"],
  ["NimbusSans-Regular.otf", "A\u0301", "Á"],
  ["NimbusSans-Regular.otf", "Á\u0323", "Á\u0323"],
  ["DejaVuSans.ttf", "Ạ", "Ạ"],
  ["DejaVuSans.ttf", "Ạ\u0301", "Ạ\u0301"],
  ["DejaVuSans.ttf", "Á\u0323", "Ạ\u0301"],
  ["DejaVuSans.ttf", "Å", "Å"]
])("preserves font-aware normalization for %s: %s", (name, text, expected) => {
  const font = new OpenTypeFont(fonts.get(name!)!);
  const execution = normalizeText(text!, font, () => false, () => {});
  expect(execution.next()).toEqual({ done: true, value: [...expected!] });
});

test.each([undefined, "A", "\u0323"])("decomposes unsupported letters only with all component glyphs (missing %s)", missing => {
  const font = new OpenTypeFont(fonts.get("DejaVuSans.ttf")!);
  const glyphId = font.glyphId.bind(font);
  vi.spyOn(font, "glyphId").mockImplementation(code => code === 0x1ea0 || code === missing?.codePointAt(0) ? 0 : glyphId(code));
  const execution = normalizeText("Ạ", font, () => false, () => {});
  expect(execution.next()).toEqual({ done: true, value: missing ? ["Ạ"] : ["A", "\u0323"] });
});

test("uses a supported intermediate composition when a component glyph is missing", () => {
  const font = new OpenTypeFont(fonts.get("DejaVuSans.ttf")!);
  const glyphId = font.glyphId.bind(font);
  vi.spyOn(font, "glyphId").mockImplementation(code => code === 0x1fa || code === 0x30a ? 0 : glyphId(code));
  const execution = normalizeText("Ǻ", font, () => false, () => {});
  expect(execution.next()).toEqual({ done: true, value: ["Å", "\u0301"] });
});

// OpenSCAD 2021.01 and 2026.11-RC1 with the byte-identical Nimbus fixture.
test.each(["Ạ", "Ạ\u0301"])("keeps empty ink and geometry for unsupported Nimbus %s", async text => {
  const evaluated = await evaluateScad(`use <NimbusSans-Regular.otf>;
    m=textmetrics("${text}",size=10,font="Nimbus Sans:style=Regular");
    echo(m.position,m.size,m.ascent,m.descent,m.advance);
    linear_extrude(height=1)text("${text}",size=10,font="Nimbus Sans:style=Regular",$fn=16);`,
  { readFile: async () => fonts.get("NimbusSans-Regular.otf")! });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse(`[${evaluated.echoes[0]!.text.slice(6)}]`) as (number | number[])[];
  expect(metrics.slice(0, 4)).toEqual([[0, 0], [0, 0], 0, 0]);
  // Missing combining-mark advance is independent of the decomposition decision.
  if (text === "Ạ") expect(metrics[4]).toEqual([3.8611, 0]);
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  expect(mesh).toEqual({ dimension: 3, vertices: [], faces: [] });
});

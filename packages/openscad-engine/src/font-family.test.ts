import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import fixtures from "./supplied-font-selection-fixtures.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map(font => [font.name, Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));
const registration = fixtures.fonts.map(font => `use <${font.name}>`).join("\n");
const readFile = async (path: string): Promise<Uint8Array> => fonts.get(path.split("/").at(-1)!)!;

// Family/style selections recorded with OpenSCAD 2026.11-RC1. Fontconfig
// ignores ASCII spaces within family names, but retains other whitespace.
test.each([
  ["LiberationSerif", "Liberation Serif", "Regular"],
  ["Li be ra tion Se rif:style=Bold", "Liberation Serif", "Bold"],
  ["TimesNewRoman:style=Italic", "Liberation Serif", "Italic"],
  ["CourierNew:weight=bold", "Liberation Mono", "Bold"],
  ["DejaVuSans:style=Bold", "DejaVu Sans", "Bold"],
  ["dE jAvU sAnS mOnO:style=Oblique", "DejaVu Sans Mono", "Oblique"],
  ["Liberation\tSerif", "Liberation Sans", "Regular"],
  ["Liberation\nSerif", "Liberation Sans", "Regular"],
  ["Liberation\rSerif", "Liberation Sans", "Regular"],
  ["Liberation\u00a0Serif", "Liberation Sans", "Regular"],
  ["Liberation_Serif", "Liberation Sans", "Regular"]
])("matches native family selection for %s", async (font, family, style) => {
  const evaluation = await evaluateScad(`${registration}\nf=fontmetrics(font=${JSON.stringify(font)});echo([f.font.family,f.font.style]);`, { readFile });
  expect(evaluation.diagnostics).toEqual([]);
  expect(JSON.parse(evaluation.echoes[0]!.text.slice(6))).toEqual([family, style]);
});

test.each([
  ["LiberationSerif:style=Bold", "Liberation Serif:style=Bold"],
  ["TimesNewRoman:style=Italic", "Times New Roman:style=Italic"],
  ["De ja Vu Sans:style=Bold", "DejaVu Sans:style=Bold"],
  ["Missing Family,DejaVu Sans,Liberation Serif:style=Bold", "DejaVu Sans:style=Bold"],
  ["DejaVu Sans Mono,Liberation Serif:style=Oblique", "DejaVu Sans Mono:style=Oblique"],
  ["Missing Family,DejaVu Sans:style=Missing,Bold,Oblique", "DejaVu Sans:style=Bold"],
  ["Liberation Sans,DejaVu Sans:style=Bold", "Liberation Sans:style=Bold"]
])("uses the selected family for metrics and outlines: %s", async (font, canonical) => {
  const evaluate = (name: string) => evaluateScad(`${registration}
    echo(textmetrics("AVéj",font=${JSON.stringify(name)}));
    text("AVéj",font=${JSON.stringify(name)},$fn=12);`, { readFile });
  const actual = await evaluate(font), expected = await evaluate(canonical);
  expect(actual.echoes.map(echo => echo.text)).toEqual(expected.echoes.map(echo => echo.text));
  expect(await buildGeometry(actual.scene, { fonts: actual.fonts })).toEqual(await buildGeometry(expected.scene, { fonts: expected.fonts }));
});

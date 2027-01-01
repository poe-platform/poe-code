import { expect, test } from "vitest";
import { evaluateScad, buildGeometry } from "./index.js";
import fixtures from "./postscript-alias-fixtures.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map(font => [font.family + ".ttf", Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));

test.each([
  ["Times", "Liberation Serif", "Regular"],
  ["Times:style=Italic", "Liberation Serif", "Italic"],
  ["Helvetica:weight=bold", "Liberation Sans", "Bold"],
  ["Courier", "Liberation Mono", "Regular"],
  ["Nimbus Roman No9 L", "Liberation Serif", "Regular"],
  ["Nimbus Sans L:bold", "Liberation Sans", "Bold"],
  ["Nimbus Mono L", "Liberation Mono", "Regular"]
])("uses the bundled fallback for %s", async (name, family, style) => {
  const evaluated = await evaluateScad(`f=fontmetrics(font=${JSON.stringify(name)});echo([f.font.family,f.font.style]);`);
  expect(JSON.parse(evaluated.echoes[0]!.text.slice(6))).toEqual([family, style]);
});

test.each([
  ["Times", "Nimbus Roman"],
  ["Helvetica", "Nimbus Sans"],
  ["Courier", "Nimbus Mono PS"],
  ["Nimbus Roman No9 L", "Nimbus Roman"],
  ["Nimbus Sans L", "Nimbus Sans"],
  ["Nimbus Mono L", "Nimbus Mono PS"]
])("selects supplied PostScript substitute %s for metrics and geometry", async (name, family) => {
  const registration = [...fonts.keys()].filter(name => name !== "Courier.ttf").map(name => `use <${name}>`).join("\n");
  const options = { readFile: async (path: string): Promise<Uint8Array> => fonts.get(path.split("/").at(-1)!)! };
  const evaluate = (font: string) => evaluateScad(`${registration}
    f=fontmetrics(font=${JSON.stringify(font)}); echo(f.font.family);
    echo(textmetrics("A",font=${JSON.stringify(font)}));
    text("A",font=${JSON.stringify(font)});`, options);
  const actual = await evaluate(name!), canonical = await evaluate(family!);
  expect(actual.diagnostics).toEqual([]);
  expect(actual.echoes.map(e => e.text)).toEqual(canonical.echoes.map(e => e.text));
  expect(await buildGeometry(actual.scene, { fonts: actual.fonts })).toEqual(await buildGeometry(canonical.scene, { fonts: canonical.fonts }));
});

test("prefers the supplied requested family over a substitute", async () => {
  const evaluated = await evaluateScad(`use <Courier.ttf>use <Nimbus Mono PS.ttf>
    echo(fontmetrics(font="Courier").font.family);`, { readFile: async path => fonts.get(path.split("/").at(-1)!)! });
  expect(evaluated.echoes[0]!.text).toBe('ECHO: "Courier"');
});

import { expect, test } from "vitest";
import { evaluateScad, buildGeometry } from "./index.js";
import fixtures from "./postscript-alias-fixtures.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map((font, index) => [`font-${index}.ttf`, Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));

test.each(["", "Missing Family"])("uses the supplied default face for %j", async name => {
  const registration = [...fonts.keys()].map(name => `use <${name}>`).join("\n");
  const [actual, explicit] = await Promise.all([name, "Liberation Sans"].map(font => evaluateScad(`${registration}
    echo(textmetrics("A", font=${JSON.stringify(font)}));
    text("A", font=${JSON.stringify(font)});`, { readFile: async path => fonts.get(path.split("/").at(-1)!)! })));
  expect(actual!.diagnostics).toEqual([]);
  expect(actual!.echoes.map(e => e.text)).toEqual(explicit!.echoes.map(e => e.text));
  expect(await buildGeometry(actual!.scene, { fonts: actual!.fonts })).toEqual(await buildGeometry(explicit!.scene, { fonts: explicit!.fonts }));
});

test.each([
  ["Consolas", "Liberation Mono"],
  ["Mono", "Liberation Mono"],
  ["Georgia", "Liberation Serif"],
  ["Bitstream Vera Sans", "Liberation Sans"],
  ["Arial Narrow", "Liberation Sans"],
  ["Century", "Liberation Serif"]
])("uses the bundled substitute for %s", async (name, family) => {
  const evaluated = await evaluateScad(`echo(fontmetrics(font=${JSON.stringify(name)}).font.family);`);
  expect(evaluated.echoes[0]!.text).toBe(`ECHO: ${JSON.stringify(family)}`);
});

test.each([
  ["Consolas", "Liberation Mono", "Regular"],
  ["Mono", "Liberation Mono", "Regular"],
  ["Georgia", "Liberation Serif", "Regular"],
  ["Bitstream Vera Sans", "DejaVu Sans", "Book"],
  ["Arial Narrow", "Liberation Sans Narrow", "Regular"],
  ["Century", "C059", "Roman"]
])("uses supplied substitute %s for metrics and geometry", async (name, family, style) => {
  const registration = [...fonts.keys()].map(name => `use <${name}>`).join("\n");
  const evaluate = (font: string) => evaluateScad(`${registration}
    f=fontmetrics(font=${JSON.stringify(font)}).font;echo([f.family,f.style]);
    echo(textmetrics("A",font=${JSON.stringify(font)}));
    text("A",font=${JSON.stringify(font)});`, { readFile: async path => fonts.get(path.split("/").at(-1)!)! });
  const actual = await evaluate(name!), canonical = await evaluate(family!);
  expect(actual.diagnostics).toEqual([]);
  expect(JSON.parse(actual.echoes[0]!.text.slice(6))).toEqual([family, style]);
  expect(actual.echoes.map(e => e.text)).toEqual(canonical.echoes.map(e => e.text));
  expect(await buildGeometry(actual.scene, { fonts: actual.fonts })).toEqual(await buildGeometry(canonical.scene, { fonts: canonical.fonts }));
});

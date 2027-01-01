import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import fixtures from "./font-family-names-fixtures.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map(font => [font.family + ".ttf", Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));

test.each(["Fixture Sans Condensed", "FixtureSansCondensed"])("selects a supplied face by its legacy family %s", async name => {
  const registration = [...fonts.keys()].map(file => `use <${file}>`).join("\n");
  const evaluate = (font: string) => evaluateScad(`${registration}
    f=fontmetrics(font=${JSON.stringify(font)}); echo([f.font.family,f.font.style]);
    echo(textmetrics("A",font=${JSON.stringify(font)})); text("A",font=${JSON.stringify(font)});`, {
    readFile: async path => fonts.get(path.split("/").at(-1)!)!
  });
  const actual = await evaluate(name), canonical = await evaluate("Fixture Sans:style=Condensed");
  expect(actual.diagnostics).toEqual([]);
  expect(actual.echoes[0]!.text).toBe('ECHO: ["Fixture Sans", "Condensed"]');
  expect(actual.echoes.map(e => e.text)).toEqual(canonical.echoes.map(e => e.text));
  expect(await buildGeometry(actual.scene, { fonts: actual.fonts })).toEqual(await buildGeometry(canonical.scene, { fonts: canonical.fonts }));
});

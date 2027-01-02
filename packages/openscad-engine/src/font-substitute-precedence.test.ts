import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import fixtures from "./postscript-alias-fixtures.json" with { type: "json" };
import native from "./font-substitute-precedence.native.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map((font, index) => [`font-${index}.ttf`, Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));
const registration = [...fonts.keys()].map(name => `use <${name}>`).join("\n");

test.each(native.cases)("selects $font with supplied substitutes=$supplied", async row => {
  const result = await evaluateScad((row.supplied ? registration : "") + "\n" + row.source, {
    readFile: async path => fonts.get(path.split("/").at(-1)!)!
  });
  expect(result.diagnostics).toEqual([]);
  expect(JSON.parse(result.echoes[0]!.text.slice(6))).toEqual(row.expected);
});

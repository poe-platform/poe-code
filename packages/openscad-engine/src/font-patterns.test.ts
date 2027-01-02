import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import { selectTextFont } from "./text-layout.js";
import fixture from "./font-instances.native.json" with { type: "json" };
import reference from "./font-patterns.native.json" with { type: "json" };
import slanted from "./font-slant.native.json" with { type: "json" };

const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));

// Recorded with OpenSCAD 2026.11-RC1 and the byte-qualified Roboto subset.
test.each(reference)("selects named face attributes for $font", async ({ font, echoes }) => {
  const evaluation = await evaluateScad(`use <Roboto-subset.ttf>
    f=fontmetrics(font=${JSON.stringify(font)});echo(f.font.style);
    echo(textmetrics("AVTo",font=${JSON.stringify(font)},size=10));`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes.map(value => value.text)).toEqual(echoes);
});

test.each(slanted.native)("selects italic and slanted named faces for $font", async ({ font, echoes }) => {
  const bytes = Uint8Array.from(atob(slanted.base64), character => character.charCodeAt(0));
  const evaluation = await evaluateScad(`use <slanted.ttf>
    f=fontmetrics(font=${JSON.stringify(font)});echo(f.font.style);
    echo(textmetrics("AV",font=${JSON.stringify(font)},size=10));`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes.map(value => value.text)).toEqual(echoes);
});

test("uses the same selected face for attribute-based geometry and metrics", async () => {
  const meshes = [];
  for (const pattern of ["weight=light:width=condensed", "style=Condensed Light"]) {
    const evaluation = await evaluateScad(`use <Roboto-subset.ttf>
      linear_extrude(2)text("AVTo",font="Roboto:${pattern}",size=10,$fn=12);`, { readFile: async () => bytes });
    expect(evaluation.diagnostics).toEqual([]);
    meshes.push(await buildGeometry(evaluation.scene, { fonts: evaluation.fonts }));
  }
  expect(meshes[0]?.dimension).toBe(3);
  expect(meshes[0]).toEqual(meshes[1]);
});

test("charges named-face selection and yields before scanning more instances", () => {
  const font = new OpenTypeFont(bytes), reason = new Error("font selection budget");
  expect(() => {
    const selection = selectTextFont("Roboto:weight=light", [font], () => { throw reason; });
    selection.next();
  }).toThrow(reason);
  const selection = selectTextFont("Roboto:width=condensed", [font], () => true);
  expect(selection.next().done).toBe(false);
  selection.return(font);
});

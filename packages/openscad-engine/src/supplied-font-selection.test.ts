import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import fixtures from "./supplied-font-selection-fixtures.json" with { type: "json" };
import native from "./supplied-font-selection.native.json" with { type: "json" };

const fonts = new Map(fixtures.fonts.map(font => [font.name, Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));
const readFile = async (path: string): Promise<Uint8Array> => fonts.get(path.split("/").at(-1)!)!;

for (const order of ["forward", "reverse"] as const) {
  const registration = (family: string): string => {
    const files = fixtures.fonts.filter(font => font.family === family);
    if (order === "reverse") files.reverse();
    return files.map(font => `use <${font.name}>;`).join("\n");
  };

  test.each(native.metrics)(`selects supplied $font with ${order} registration`, async row => {
    const font = JSON.stringify(row.font);
    const evaluation = await evaluateScad(`${registration(row.family)}
      f=fontmetrics(font=${font});echo([f.font.family,f.font.style]);
      m=textmetrics("AVéj",size=12,spacing=1.1,font=${font});
      echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);`, { readFile });
    expect(evaluation.diagnostics).toEqual([]);
    expect(JSON.parse(evaluation.echoes[0]!.text.slice(6))).toEqual([row.family, row.style]);
    const actual = (JSON.parse(evaluation.echoes[1]!.text.slice(6)) as (number | number[])[]).flat();
    const expected = row.metrics.flat();
    expect(actual).toHaveLength(expected.length);
    for (let i = 0; i < actual.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 3);
  });

  test.each(native.solids)(`extrudes supplied $font with ${order} registration`, async row => {
    const evaluation = await evaluateScad(`${registration(row.family)}
      linear_extrude(1)text("AVéj",size=12,spacing=1.1,font=${JSON.stringify(row.font)},$fn=12);`, { readFile });
    expect(evaluation.diagnostics).toEqual([]);
    const geometry = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
    if (geometry?.dimension !== 3) throw new Error("Expected text solid");
    expect(Math.abs(meshVolume(geometry) - row.volume) / row.volume).toBeLessThan(2e-5);
    const bounds = meshBounds(geometry);
    // Native OFF output rounds coordinates to six significant digits.
    for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2]) {
      expect(Math.abs(bounds[edge][axis]! - row.bounds[edge][axis]!)).toBeLessThanOrEqual(1e-4);
    }
  });
}

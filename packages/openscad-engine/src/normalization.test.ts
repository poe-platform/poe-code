import { expect, test } from "vitest";
import { OpenTypeFont } from "./opentype.js";
import { normalizeText } from "./text-normalization.js";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./normalization-fixtures.json" with { type: "json" };
import native from "./normalization.native.json" with { type: "json" };

test.each(native)("matches native font-aware normalization: $name $letters $direction spacing=$spacing", async row => {
  const fixture = fixtures.fonts.find(font => font.name === row.name);
  const bytes = fixture && Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
  const evaluated = await evaluateScad(row.source, { readFile: async () => { if (!bytes) throw new Error("Unknown fixture font"); return bytes; } });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    const expected = row.metrics[i]![axis]!;
    // Allow one scaled font-coordinate grid unit in the native metrics.
    expect(Math.abs(metrics[i]![axis]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, 1e-5 * Math.abs(expected)) + 1e-10);
  }
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected a text solid");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(fixture ? 1e-5 : 1e-4);
  const bounds = meshBounds(mesh);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 3);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 3);
  }
});

test.each(["step", "allocate"])("bounds normalization and preserves %s failures", field => {
  const font = new OpenTypeFont(Uint8Array.from(atob(fixtures.fonts[0]!.base64), character => character.charCodeAt(0)));
  const reason = new Error(`stop ${field}`);
  const execution = normalizeText("A\u0301\u0323", font, () => { if (field === "step") throw reason; return true; }, () => { if (field === "allocate") throw reason; });
  expect(() => { while (!execution.next().done) { /* Resume cooperative work. */ } }).toThrow(reason);
});

test("yields while reordering combining marks", () => {
  const font = new OpenTypeFont(Uint8Array.from(atob(fixtures.fonts[0]!.base64), character => character.charCodeAt(0)));
  const execution = normalizeText("A\u0301\u0323", font, () => true, () => {});
  let yields = 0;
  for (;;) {
    const next = execution.next();
    if (next.done) { expect(next.value.join("")).toBe("A\u0323\u0301"); break; }
    yields++;
  }
  expect(yields).toBeGreaterThan(3);
});

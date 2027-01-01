import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";

// Recorded OpenSCAD 2026.11-RC1 CSG colors; alpha overrides the string's alpha.
test.each([
  ["#FFFFFF", [1, 1, 1, 1]],
  ["#abc", [0.666667, 0.733333, 0.8, 1]],
  ["#abcd", [0.666667, 0.733333, 0.8, 0.866667]],
  ["#123456", [0.0705882, 0.203922, 0.337255, 1]],
  ["#12345678", [0.0705882, 0.203922, 0.337255, 0.470588]],
  ["#FF000080", [1, 0, 0, 0.501961]],
  ["#80FF0000", [0.501961, 1, 0, 0]],
  ["transparent", [0, 0, 0, 0]],
  ["ReD", [1, 0, 0, 1]]
] as const)("retains native color channels for %s", async (name, expected) => {
  for (const alpha of [undefined, 0.25]) {
    const mesh = await buildGeometry((await evaluateScad(`color(${JSON.stringify(name)}${alpha === undefined ? "" : `,${alpha}`})cube(1);`)).scene);
    if (mesh?.dimension !== 3) throw new Error("Expected a solid");
    for (const face of mesh.faces) {
      expect(face.color).toBeDefined();
      for (let channel = 0; channel < 4; channel++)
        expect(face.color![channel]).toBeCloseTo(channel === 3 && alpha !== undefined ? alpha : expected[channel]!, 6);
    }
  }
});

test.each(["#ab", "#abcde", "#1234567", "#123456789", "#GGFFFF", " #fff", "#fff ", "#12 456", "#0x1234"])("rejects malformed color %s without accepting a numeric prefix", async name => {
  const warnings: string[] = [];
  const mesh = await buildGeometry((await evaluateScad(`color(${JSON.stringify(name)})cube(1);`)).scene, { onDiagnostic: diagnostic => warnings.push(diagnostic.message) });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(mesh.faces.every(face => face.color === undefined)).toBe(true);
  expect(warnings).toEqual([`Unable to parse color ${JSON.stringify(name)}`]);
});

test("retains hexadecimal alpha on planar geometry", async () => {
  const region = await buildGeometry((await evaluateScad('color("#0f08")square(3);')).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar region");
  expect(region.color).toEqual([0, 1, 0, 8 / 15]);
});

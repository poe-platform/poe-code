import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";

// Recorded OpenSCAD 2027.01.01 binary STL diagonals. The tie is relative
// to the diagonals in the profile plane, independent of extrusion height.
test.each([.1, 1, 10])("selects nearly equal extrusion diagonals at scale %s", async scale => {
  for (const height of [5, 50]) for (const twist of [-20, 20]) for (const offset of [-.0001, -.001]) {
    const result = await buildGeometry((await evaluateScad(`linear_extrude(height=${height * scale},twist=${twist},slices=1,segments=0)
      polygon([[${10 * scale},0],[${20 * scale},${offset * scale}],[${20 * scale},${5 * scale}],[${10 * scale},${5 * scale}]]);`)).scene);
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    const a = result.vertices.findIndex(([x, y, z]) => x === 10 * scale && y === 0 && z === 0);
    const b = result.vertices.findIndex(([x, y, z]) => x === 20 * scale && y < 0 && z === 0);
    const side = result.faces.find(face => face.vertices.includes(a) && face.vertices.includes(b)
      && face.vertices.some(i => result.vertices[i]![2] > 0));
    expect(side).toBeDefined();
    const top = result.vertices[side!.vertices.find(i => result.vertices[i]![2] > 0)!]!;
    const usesOuterCorner = Math.hypot(top[0], top[1]) > 15 * scale;
    expect(usesOuterCorner, `height=${height}, twist=${twist}, offset=${offset}`).toBe(offset === -.0001 ? twist > 0 : twist < 0);
  }
});

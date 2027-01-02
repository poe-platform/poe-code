import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds } from "./index.js";

// Reduced from bmcage's CC BY screw box: https://www.thingiverse.com/thing:56381
// Native OpenSCAD 2027.01.01 produces a closed solid entirely above z=0.
test("keeps clipping slivers from classifying empty space as solid", async () => {
  const scene = (await evaluateScad(`difference($fn = 0, $fa = 12, $fs = 2) {
	linear_extrude(height = 45, twist = -100, slices = 9, convexity = 10, $fn = 0, $fa = 12, $fs = 2) {
		polygon(points = [[-14.265786364674568, 9.264309987425804], [-15.53940823674202, 6.918590299785137], [-15.703320980072021, 6.507739745080471], [-12.92452909052372, 5.356158219277859], [-11.106908716261387, 8.52263081073761], [-2.2202505320310593, -16.864477083086967], [-0.890234611928463, -16.986688390374184], [0.4452698901295662, -17.00417110323906], [1.7780291587114334, -16.91681744158268], [2.215792551636696, -16.85334476828575], [1.4621834382414818, -13.923434190452099], [0.3652559667825699, -13.995234481990337], [-1.8273604288697243, -13.88018050789833]], paths = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9, 10, 11, 12]], $fn = 0, $fa = 12, $fs = 2);
	}
	translate(v = [0, 0, -2], $fn = 0, $fa = 12, $fs = 2) {
		cylinder(h = 4.02, r1 = 16.99, r2 = 13, $fn = 80, $fa = 12, $fs = 2);
	}
}

`)).scene;
  const result = await buildGeometry(scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(result).min[2]).toBe(0);
  const edges = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(count => count !== 0)).toEqual([]);
});

import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { regionArea } from "./regions.js";

test.each([-1.4, 1.4])("keeps rounded strip corners near snapped polygon edges at x=%s", async x => {
  for (const ends of [[-1.6, 1.6], [1.6, -1.6]]) {
    const evaluation = await evaluateScad(`
      $fn=12; x=${x};
      union() {
        polygon([[x-.4,-1.6],[x-.4,1.6],[x+.4,1.6],[x+.4,-1.6]]);
        for(y=${JSON.stringify(ends)}) translate([x,y]) circle(.4);
      }
    `);
    const region = await buildGeometry(evaluation.scene);
    if (region?.dimension !== 2) throw new Error("Expected a rounded strip");
    expect(region.contours).toHaveLength(1);
    // Rectangle plus the two halves of a regular twelve-sided circle.
    expect(region.contours.reduce((area, contour) => area + regionArea(contour), 0)).toBeCloseTo(.8 * 3.2 + .48, 7);
    const points = region.contours.flat();
    expect(Math.min(...points.map(point => point[0]))).toBeCloseTo(x - .4, 8);
    expect(Math.max(...points.map(point => point[0]))).toBeCloseTo(x + .4, 8);
  }
});

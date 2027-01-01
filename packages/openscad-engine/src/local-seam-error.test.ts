import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import { faceTolerance, vertexTolerance, type Mesh } from "./mesh.js";
import { conformMesh } from "./topology.js";

test.each([1, -1])("uses a constructed crossing's own error when closing a seam (side %i)", sign => {
  for (const closed of [true, false]) for (const index of [0, 1, 4]) for (const error of [0, 1e-6, 1e-5, 2e-5]) {
    const offset = sign * 4e-6;
    const mesh: Mesh = {
      dimension: 3, closed,
      vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,offset,0]],
      faces: [[0,2,1], [0,4,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices }))
    };
    if (error) vertexTolerance.set(mesh.vertices[index]!, error);
    const running = conformMesh(mesh, new GeometryBudget({}));
    let result = running.next();
    while (!result.done) result = running.next();
    const repaired = closed && error * (index === 4 ? 1 : index === 0 ? 0.75 : 0.25) >= Math.abs(offset);
    expect(result.value.vertices).toEqual(mesh.vertices);
    expect(result.value.faces[0]!.vertices).toEqual(repaired ? [0,2,1,4] : [0,2,1]);
    expect(result.value.faces.slice(1)).toEqual(mesh.faces.slice(1));
    if (repaired) {
      expect(faceTolerance.get(result.value.faces[0]!)).toBeGreaterThanOrEqual(Math.abs(offset));
      expect(faceTolerance.get(result.value.faces[0]!)).toBeLessThan(error);
    }
  }
});

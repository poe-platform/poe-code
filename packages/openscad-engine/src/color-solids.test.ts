import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([
  { operation: "union", volume: 2.64 },
  { operation: "difference", volume: 1.64 },
  { operation: "intersection", volume: .36 },
])("preserves separated solid membership through color and $operation", async ({ operation, volume }) => {
  const source = `${operation}(){
    color("red")union(){color("blue")cube(1);translate([1.0000000000000002,.5,0])cube(1);}
    union(){translate([-.5,.8,0])cube([1.5,.2,2]);translate([.8,1.3,0])cube([1,.2,2]);}
  }`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 10);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
  expect(result.faces.some(face => face.color?.join(",") === "1,0,0,1")).toBe(true);
  expect(result.faces.some(face => face.color?.join(",") === "0,0,1,1")).toBe(true);
});

import { expect, test } from "vitest";
import { hull3 } from "./hull.js";
import { GeometryBudget } from "./geometry-budget.js";
import { meshVolume, type Mesh, type Vec3 } from "./mesh.js";

// Numeric hull input reduced from Jinja's Key Carabiner (CC BY-SA):
// https://www.thingiverse.com/thing:57174
// Native OpenSCAD 2027.01.01 binary STL volume: 3.4996838107767503.
test("finishes a hull when a rounded face normal sees a coplanar point", () => {
  const points: Vec3[] = [
    [
        -1.8117333157176447,
        -6.761480784023478,
        0
    ],
    [
        -1.6508329468949248,
        -6.828127898980681,
        0
    ],
    [
        -1.6508329468949248,
        -6.694833669066274,
        0
    ],
    [
        -2.5677891809466193,
        -6.649775775772372,
        0.01519224698779198
    ],
    [
        -2.5677891809466193,
        -6.577848345501356,
        0.01519224698779198
    ],
    [
        -2.5677891809466193,
        -6.505920915230341,
        0.01519224698779198
    ],
    [
        -2.6232382359868107,
        -6.482953164611921,
        0.08127385753789418
    ],
    [
        -3.394141003279689,
        -6.163634783128261,
        0.9999999999999999
    ],
    [
        -1.3941410032796888,
        -6.163634783128261,
        1.0000000000000002
    ],
    [
        -2.394141003279689,
        -6.873760154459508,
        0.16090036882272007
    ],
    [
        -2.4890361841691235,
        -6.348751112794234,
        0.08127385753789396
    ],
    [
        -2.1109700378118226,
        -5.695141599868429,
        5
    ],
    [
        -1.6979595738276945,
        -6.647707042133512,
        6
    ]
];
  const execution = hull3(points, new GeometryBudget({ maxOperations: 20_000 }));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(meshVolume(result)).toBeCloseTo(3.4996838107767503, 5);
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`, directions = edges.get(key) ?? [];
    directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});

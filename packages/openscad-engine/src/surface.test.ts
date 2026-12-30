import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";
import { encodePng } from "./png.js";

async function surface(data: string | Uint8Array, parameters = "") {
  const scene = (await evaluateScad(`surface("heightmap"${parameters});`)).scene;
  const result = await buildGeometry(scene, { readFile: async () => typeof data === "string" ? new TextEncoder().encode(data) : data });
  if (result?.dimension !== 3) throw new Error("Expected a surface mesh");
  return result;
}

test("builds a closed height map with averaged cell centers and native bottom plane", async () => {
  const positive = await surface("# heights\n1 2\n3 4\n");
  expect(meshBounds(positive)).toEqual({ min: [0, 0, 0], max: [1, 1, 4] });
  expect(positive.vertices).toContainEqual([0.5, 0.5, 2.5]);
  expect(meshVolume(positive)).toBeCloseTo(2.5, 10);
  const edges = new Map<string, number[]>();
  for (const face of positive.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, [...edges.get(key) ?? [], a < b ? 1 : -1]);
  }
  expect([...edges.values()].every(directions => directions.length === 2 && directions[0]! + directions[1]! === 0)).toBe(true);
  const negative = await surface("-5 2\n3 4", ",center=true");
  expect(meshBounds(negative)).toEqual({ min: [-0.5, -0.5, -6], max: [0.5, 0.5, 4] });
  expect(meshVolume(negative)).toBeCloseTo(7, 10);
});

test("decodes recorded packed, 16-bit, interlaced and filtered PNG samples", async () => {
  // Independently encoded PNGs; volumes checked against native OpenSCAD OFF exports.
  const cases: [string, number][] = [
    ["iVBORw0KGgoAAAANSUhEUgAAAAIAAAACEAAAAAAHTY67AAAAEklEQVR4nGNgZGRkYmhg+P8fAAUrAoQIeyB2AAAAAElFTkSuQmCC", 38.3045],
    ["iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAgMAAAAP2OW3AAAADFBMVEX/AAAA/wAAAP/////7AGD2AAAADElEQVR4nGMQYNgAAADkAMEnqOhXAAAAAElFTkSuQmCC", 43.78],
    ["iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAGK06rlAAAAD0lEQVR4nGP4zwAEEAIIACDuBfv1K+nKAAAAAElFTkSuQmCC", 43.78],
    ["iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAIAAADg0arLAAAAI0lEQVR4nGPgEpEzsnFj5BaV19DQYGIEA2Z2HkFRUVEWCA8AMtACIblNrq0AAAAASUVORK5CYII=", 38.5098],
  ];
  for (const [encoded, volume] of cases) expect(meshVolume(await surface(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))))).toBeCloseTo(volume, 3);
});

test("pads ragged rows with zero, ignores invert for text, and keeps a high map's base at zero", async () => {
  expect(meshVolume(await surface("1 2 3\n4 5", ",invert=true"))).toBeCloseTo(5.5, 10);
  expect(meshVolume(await surface("5 6\n7 8"))).toBeCloseTo(6.5, 10);
});

test("reads PNG luminance with flipped image rows, ignored alpha, and negative inversion", async () => {
  const bytes = encodePng({ width: 2, height: 2, pixels: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 0]) });
  const result = await surface(bytes);
  expect(meshBounds(result)).toEqual({ min: [0, 0, 6.22], max: [1, 1, 100] });
  expect(meshVolume(result)).toBeCloseTo(43.78, 8);
  expect(result.vertices).toContainEqual([0, 0, 7.22]);
  const inverse = await surface(bytes, ",invert=true");
  expect(meshBounds(inverse)).toEqual({ min: [0, 0, -101], max: [1, 1, -7.22] });
  expect(meshVolume(inverse)).toBeCloseTo(51, 8);
});

test("rejects oversized height maps and corrupt PNG input before generating geometry", async () => {
  const scene = (await evaluateScad('surface("heights");')).scene;
  const bytes = encodePng({ width: 3, height: 3, pixels: new Uint8Array(36) });
  await expect(buildGeometry(scene, { maxVertices: 4, readFile: async () => bytes })).rejects.toThrow("vertex limit");
  const damaged = bytes.slice(); damaged[20] = damaged[20]! ^ 1;
  await expect(surface(damaged)).rejects.toThrow("PNG");
});

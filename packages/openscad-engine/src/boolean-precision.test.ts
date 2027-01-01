import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume, renderImage } from "./index.js";
import native from "./boolean-precision.native.json" with { type: "json" };

test.each(native.cases.flatMap(reference => [
  { ...reference, transform: "", determinant: 1 },
  { ...reference, transform: "translate([10,-20,30])", determinant: 1 },
  { ...reference, transform: "scale([0.5,2,3])", determinant: 3 },
  { ...reference, transform: "mirror([1,0,0])", determinant: 1 },
  { ...reference, transform: 'color("red")', determinant: 1 },
]))("renders Boolean fragments at construction precision: $name $transform", async reference => {
  const source = `${reference.transform}{${reference.source}}`;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(mesh) / (reference.volume * reference.determinant) - 1)).toBeLessThan(1e-5);
  const image = await renderImage(mesh, { width: 40, height: 40 });
  expect(image.pixels.length).toBe(40 * 40 * 4);
});

test("translation preserves face precision without revisiting an unchanged boundary", async () => {
  const scene = (await evaluateScad("translate([1,2,3])sphere(2,$fn=16);")).scene;
  const mesh = await buildGeometry(scene, { maxOperations: 800 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const bounds = meshBounds(mesh);
  for (const axis of [0,1,2] as const) {
    expect(bounds.min[axis]).toBeCloseTo(axis + 1 - 1.96157056, 7);
    expect(bounds.max[axis]).toBeCloseTo(axis + 1 + 1.96157056, 7);
  }
});

test("reflection counts copied faces toward the cumulative geometry budget", async () => {
  const scene = (await evaluateScad("mirror([1,0,0])cube(1);")).scene;
  await expect(buildGeometry(scene, { maxFaces: 6 })).rejects.toThrow("geometry face limit exceeded");
  const mesh = await buildGeometry(scene, { maxFaces: 12 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(1, 12);
});


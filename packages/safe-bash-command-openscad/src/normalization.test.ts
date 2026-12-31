import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

// OpenSCAD 2026.11-RC1, Liberation Sans 2.00.1, size 10, height 1.
// Compact bounds and volumes from recorded native OFF exports; their vertex
// coordinates have six significant digits, so volume error grows with width.
const textCases = [
  { count: 8, direction: "ltr", volume: 330.3701824145, bounds: [[1.1393, 91.4168], [0, 9.5548], [0, 1]] },
  { count: 32, direction: "ltr", volume: 1321.463630724, bounds: [[1.1393, 369.087], [0, 9.5548], [0, 1]] },
  { count: 128, direction: "ltr", volume: 5285.933843444, bounds: [[1.1393, 1479.77], [0, 9.5548], [0, 1]] },
  { count: 8, direction: "ttb", volume: 330.3684733114, bounds: [[-4.6455, 4.6448], [-102.532, -1.7367], [0, 1]] },
  { count: 32, direction: "ttb", volume: 1321.4750947604, bounds: [[-4.6455, 4.6448], [-415.358, -1.7367], [0, 1]] }
];

const cases = [
  ...textCases.map(reference => ({ ...reference,
    name: `${reference.count} ${reference.direction} glyphs`,
    source: `linear_extrude(height=1)text("${"M".repeat(reference.count)}",size=10,font="Liberation Sans:style=Regular",direction="${reference.direction}");`
  })),
  ...[8, 32, 128].map(count => ({ name: `${count} squares`, volume: count,
    bounds: [[0, 3 * (count - 1) + 1], [0, 1], [0, 1]],
    source: `linear_extrude(height=1)for(i=[0:${count - 1}])translate([3*i,0])square([1,1]);`
  }))
];

test.each(cases)("exports normalized extrusion of $name", async ({ source, volume, bounds }) => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand().execute({ command: "openscad",
    args: createCommandArguments(["main.scad", "-o", "out.off", "--quiet"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }
  });
  expect(result.exitCode, new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])))).toBe(0);
  expect(stdout.flatMap(bytes => [...bytes])).toEqual([]);
  expect(stderr.flatMap(bytes => [...bytes])).toEqual([]);
  const mesh = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(fs, filename)
  });
  if (mesh?.dimension !== 3) throw new Error("Expected an exported solid");
  expect(Math.abs(meshVolume(mesh) - volume)).toBeLessThan(0.03);
  for (const axis of [0, 1, 2] as const) {
    const coordinates = mesh.vertices.map(point => point[axis]);
    for (const [index, actual] of [Math.min(...coordinates), Math.max(...coordinates)].entries()) {
      const expected = bounds[axis]![index]!;
      expect(Math.abs(actual - expected)).toBeLessThan(Math.max(0.0005, Math.abs(expected) * 0.000005));
    }
  }
  expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
}, 15_000);

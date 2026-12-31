import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

test.each([
  { x: 120, y: 100, shift: 0 }, { x: 240, y: 100, shift: 0 },
  { x: 100, y: 240, shift: 0 }, { x: 120, y: 100, shift: 1920 }
])("exports paired OFF edges with a component at $x,$y and translation $shift", async ({ x, y, shift }) => {
  const source = `linear_extrude(1)translate([${shift},0])union(){
    union(){
      polygon([[9.062095837349379,14.832119738569117],[28.923333,5.499992],[15.61817,27.426222]]);
      polygon([[5.725978,8.423497],[26.812378199662447,48.93009490571278],[0.8474184175197834,10.963114372792688]]);
    }
    translate([${x},${y}])square(1);
  }`;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
    const result = await createOpenScadCommand().execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", "--quiet"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    expect(result.exitCode, stderr.map(bytes => new TextDecoder().decode(bytes)).join("")).toBe(0);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out.off")).trim().split("\n");
    expect(lines[0]).toBe("OFF");
    const [vertexCount, faceCount] = lines[1]!.split(/\s+/).map(Number);
    const faces = lines.slice(2 + vertexCount!).map(line => line.split(/\s+/).map(Number).slice(1));
    expect(faces).toHaveLength(faceCount!);
    const edges = new Map<string, number[]>();
    for (const face of faces) for (let i = 0; i < face.length; i++) {
      const a = face[i]!, b = face[(i + 1) % face.length]!;
      expect(a).not.toBe(b);
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      const directions = edges.get(key) ?? [];
      directions.push(a < b ? 1 : -1); edges.set(key, directions);
    }
    for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
  } finally {
    await fs.destroy();
  }
});

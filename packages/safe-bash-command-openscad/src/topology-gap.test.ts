import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { meshVolume, type Mesh } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";
import native from "./topology-gap.native.json" with { type: "json" };

test.each(native.cases.flatMap(row => [0.1, 1, 10].map(scale => ({ ...row, scale }))))(
  "exports closed OFF surfaces for $name at scale $scale", async ({ source, volume, scale }) => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(`scale(${scale})${source}`);
  try {
    await writeFuseFile(fs, "/model.scad", input);
    const stdout: number[] = [], stderr: number[] = [];
    const result = await createOpenScadCommand().execute({ command: "openscad",
      args: createCommandArguments(["model.scad", "-o", "out.off", "--quiet"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(...bytes); } }, stderr: { async write(bytes) { stderr.push(...bytes); } } });
    expect(result.exitCode).toBe(0); expect(stdout).toEqual([]); expect(stderr).toEqual([]);
    expect(await readFuseFile(fs, "/model.scad")).toEqual(input);
    // Inspect exported indices directly: importing the OFF would repair it again.
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out.off")).trim().split("\n");
    expect(lines[0]).toBe("OFF");
    const [vertexCount, faceCount] = lines[1]!.trim().split(/\s+/).map(Number);
    const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
    for (const line of lines.slice(2, 2 + vertexCount!)) {
      const [x, y, z] = line.trim().split(/\s+/).map(Number);
      mesh.vertices.push([x!, y!, z!]);
    }
    for (const line of lines.slice(2 + vertexCount!, 2 + vertexCount! + faceCount!)) {
      const [count, ...indices] = line.trim().split(/\s+/).map(Number);
      mesh.faces.push({ vertices: indices.slice(0, count) });
    }
    expect(meshVolume(mesh) / scale ** 3).toBeCloseTo(volume, 8);
    const balances = new Map<string, number>();
    for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
    }
    expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
  } finally { await fs.destroy(); }
});

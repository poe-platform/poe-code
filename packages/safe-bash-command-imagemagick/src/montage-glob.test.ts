import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["*.ppm"], order: [0, 1, 2, 3] },
  { inputs: ["?.ppm"], order: [0, 1, 3] },
  { inputs: ["[ab].ppm"], order: [0, 1] },
  { inputs: ["[a-b].ppm"], order: [0, 1] },
  { inputs: ["[a-z].ppm"], order: [0, 1] },
  { inputs: ["Z.ppm", "a.ppm", "b.ppm"], order: [3, 0, 1] },
  { inputs: ["a.ppm", "b.ppm", "two words.ppm"], order: [0, 1, 2] },
  { inputs: ["*.ppm", "-reverse"], order: [3, 2, 1, 0] },
  { inputs: ["b.ppm", "[ab].ppm", "a.ppm"], order: [1, 0, 1, 0] },
  { inputs: ["missing*.ppm"], order: [] },
])(`expands montage filename wildcards via sync: $inputs`, async ({ inputs, order }) => {
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
  const files = new Map<string, Uint8Array>();
  for (const [name, color] of [["Z.ppm", 3], ["two words.ppm", 2], ["b.ppm", 1], ["a.ppm", 0], [".hidden.ppm", 0]] as const)
    files.set(name, new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), ...colors[color]!]));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/images");
  await mkdirFusePath(fs, "/images/directory.ppm");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/images/${name}`, bytes);
  const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...inputs, "-depth", "8", "rgb:-"];
  let bytes: Uint8Array | undefined, exitCode: number, stderr: string;
  {
    const result = runMontageCliSync(args, files);
    ({ exitCode, stderr, stdoutBytes: bytes } = result);
  }
  expect(exitCode, stderr).toBe(order.length ? 0 : 1);
  if (order.length) expect(stderr).toBe("");
  else expect(stderr).toContain("missing*.ppm");
  expect([...(bytes ?? [])]).toEqual(order.flatMap(index => colors[index]!));
});

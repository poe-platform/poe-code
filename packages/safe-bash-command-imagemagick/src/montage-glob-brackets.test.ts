import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["class-[!ab].ppm"], order: [4, 1, 2] },
  { inputs: ["class-[^ab].ppm"], order: [5, 1, 2] },
  { inputs: ["class-[ab].ppm"], order: [1, 2] },
  { inputs: ["class-[!a-b].ppm"], order: [4, 1, 2] },
  { inputs: ["class-[^a-b].ppm"], order: [5, 1, 2] },
  { inputs: ["class-[!].ppm"], order: [4] },
  { inputs: ["class-[^].ppm"], order: [5] },
])(`matches literal montage bracket punctuation via sync: $inputs`, async ({ inputs, order }) => {
  const files = new Map<string, Uint8Array>();
  for (const [name, red] of [["a", 1], ["b", 2], ["c", 3], ["!", 4], ["^", 5]] as const)
    files.set(`class-${name}.ppm`, new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), red, 0, 0]));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/images");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/images/${name}`, bytes);
  const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...inputs, "-depth", "8", "rgb:-"];
  let bytes: Uint8Array | undefined, exitCode: number, stderr: string;
  {
    const result = runMontageCliSync(args, files);
    ({ exitCode, stderr, stdoutBytes: bytes } = result);
  }
  expect(exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect([...(bytes ?? [])]).toEqual(order.flatMap(red => [red, 0, 0]));
});

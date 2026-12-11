import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["brace-{a,b}.ppm"], order: [1, 2] },
  { inputs: ["brace-{a,test}.ppm"], order: [1, 3] },
  { inputs: ["brace-[ab].ppm"], order: [1, 2] },
  { inputs: ["brace-{test,a}.ppm"], order: [1, 3] },
  { inputs: ["brace-{a,a}.ppm"], order: [1] },
  { inputs: ["brace-{a,missing}.ppm"], order: [1] },
  { inputs: ["brace-{a,t*}.ppm"], order: [1, 3] },
  { inputs: ["brace-{z*,b}.ppm"], order: [2] },
  { inputs: ["brace-{a,te}.ppm"], order: [1] },
  { inputs: ["brace-{a}.ppm"], order: [1] },
  { inputs: ["brace-{missing,none}.ppm"], order: [] },
])(`expands quoted montage brace alternatives via sync: $inputs`, async ({ inputs, order }) => {
  const files = new Map<string, Uint8Array>();
  for (const [name, red] of [["a", 1], ["b", 2], ["test", 3], ["unused", 4]] as const)
    files.set(`brace-${name}.ppm`, new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), red, 0, 0]));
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
  expect(exitCode, stderr).toBe(order.length ? 0 : 1);
  if (order.length) expect(stderr).toBe("");
  else expect(stderr).toContain(inputs[0]);
  expect([...(bytes ?? [])]).toEqual(order.flatMap(red => [red, 0, 0]));
});

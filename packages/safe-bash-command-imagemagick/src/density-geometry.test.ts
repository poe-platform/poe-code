import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const beforeInput of [false, true])
it.each([
  { density: "100:50", x: 2, y: 1 },
  { density: "(100x50)", x: 100, y: 50 },
  { density: "100x50", x: 100, y: 50 },
])(`sync: $density (before input=${beforeInput})`, async ({ density, x, y }) => {

  const files = new Map<string, Uint8Array>();
  const settings = ["-units", "PixelsPerCentimeter", "-density", density];
  const args = [...(beforeInput ? [...settings, "xc:red"] : ["xc:red", ...settings]),
    "-write", "PNG24:/output.png", "-format", "%x/%y/%U", "info:-"];

  const result = runMagickCliSync(args, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(`${x}/${y}/PixelsPerCentimeter`);
  const output = files.get("/output.png")!;
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  let physical: number[] | undefined;
  for (let offset = 8; offset + 12 <= output.length; offset += view.getUint32(offset) + 12) {
    if (view.getUint32(offset + 4) === 0x70485973) {
      physical = [view.getUint32(offset + 8), view.getUint32(offset + 12), output[offset + 16]!];
    }
  }
  expect(physical).toEqual([x * 100, y * 100, 1]);
});

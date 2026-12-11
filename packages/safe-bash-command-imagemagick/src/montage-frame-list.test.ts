import { expect, it } from "vitest";

import { runMagickCliSync, runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["trio.gif"], order: [0, 1, 2] },
  { inputs: ["trio.gif", "-reverse"], order: [2, 1, 0] },
  { inputs: ["trio.gif", "+duplicate"], order: [0, 1, 2, 2] },
  { inputs: ["trio.gif", "-duplicate", "1,1"], order: [0, 1, 2, 1] },
  { inputs: ["trio.gif", "+clone"], order: [0, 1, 2, 2] },
  { inputs: ["trio.gif", "-delete", "1"], order: [0, 2] },
  { inputs: ["trio.gif", "+swap"], order: [0, 2, 1] },
  { inputs: ["trio.gif", "-insert", "0"], order: [2, 0, 1] },
  { inputs: ["trio.gif[0-2]", "-reverse"], order: [2, 1, 0] },
  { inputs: ["trio.gif[1]", "trio.gif", "-reverse"], order: [2, 1, 0, 1] },
  { inputs: ["trio.gif[0]", "(", "trio.gif", "-reverse", ")"], order: [0, 2, 1, 0] },
  { inputs: ["trio.gif", "(", "-clone", "1", ")"], order: [0, 1, 2, 1] },
])(`applies montage operators to frames via sync: $inputs`, async ({ inputs, order }) => {
  const files = new Map<string, Uint8Array>();
  expect(runMagickCliSync(["-size", "1x1", "xc:red", "xc:lime", "xc:blue", "trio.gif"], files).exitCode).toBe(0);

  const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...inputs, "-depth", "8", "rgb:-"];
  let bytes: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    bytes = result.stdoutBytes!;
  }
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  expect([...bytes]).toEqual(order.flatMap(index => colors[index]!));
});

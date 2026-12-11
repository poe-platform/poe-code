import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

  it.each([
    { inputs: ["xc:red", "xc:lime"], hex: "ff000000ff00ffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "1"], hex: "ff00000000ffffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "+delete"], hex: "ff000000ff00ffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "1", "xc:black"], hex: "ff00000000ff000000" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "-2"], hex: "ff00000000ffffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "0,2"], hex: "00ff00ffffffffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "0-1"], hex: "0000ffffffffffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-delete", "1,1"], hex: "ff00000000ffffffff" },
    { inputs: ["xc:red", "xc:lime", "-delete", "99"], hex: "ff000000ff00ffffff" },
    { inputs: ["xc:red", "xc:lime", "-delete", "0-1", "xc:blue"], hex: "0000ffffffffffffff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "+delete", "+delete"], hex: "ff0000ffffffffffff" },
    { inputs: ["xc:red", "(", "xc:lime", "xc:blue", "-delete", "0", ")"], hex: "ff00000000ffffffff" },
    { inputs: ["xc:red", "(", "xc:lime", "xc:blue", "+delete", ")"], hex: "ff000000ff00ffffff" },
  ])(`sync deletes selected montage inputs before layout: $inputs`, async ({ inputs, hex }) => {
    const args = ["-background", "white", "-geometry", "1x1+0+0", "-tile", "3x", ...inputs, "-depth", "8", "rgb:-"];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });

it.each([
  ["-delete", "0", "xc:red", "png:-"],
  ["+delete", "xc:red", "png:-"],
  ["xc:red", "-delete"],
  ["xc:red", "-delete", "no", "png:-"],
  ["xc:red", "-delete", "0\n", "png:-"],
  ["xc:red", "+delete", "png:-"],
])("rejects invalid montage deletion without producing output: %j", (...args) => {
  const result = runMontageCliSync(args, new Map());
  expect(result.exitCode).toBe(1);
  expect(result.stderr).not.toBe("");
  expect(result.stdoutBytes).toBeUndefined();
});

  it(`sync preserves the labels and sizes of surviving montage inputs`, async () => {
    const outputs: Uint8Array[] = [];
    for (const inputs of [
      ["-label", "A", "-size", "30x2", "xc:red", "-label", "B", "-size", "40x2", "xc:lime", "-label", "C", "-size", "50x2", "xc:blue", "-delete", "1"],
      ["-label", "A", "-size", "30x2", "xc:red", "-label", "C", "-size", "50x2", "xc:blue"]
    ]) {
      const args = ["-geometry", "+0+0", "-tile", "2x1", ...inputs, "png:-"];

      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      outputs.push(result.stdoutBytes!);
    }
    expect(outputs[0]).toEqual(outputs[1]);
  });

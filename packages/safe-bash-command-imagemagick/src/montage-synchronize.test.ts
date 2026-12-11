import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

it.each([
  { options: [] },
  { options: ["-synchronize"] },
  { options: ["+synchronize"] },
  { options: ["-synchronize", "+synchronize"] },
  { options: ["+synchronize", "-synchronize"] },
])(`writes a complete montage contact sheet via sync: $options`, async ({ options }) => {
  const args = [...options, "xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", "/sheet.ppm"];

  const files = new Map<string, Uint8Array>();
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  }
  const output = files.get("/sheet.ppm")!;
  expect(Buffer.from(output).toString("hex")).toBe("50360a3220310a3235350aff00000000ff");
});

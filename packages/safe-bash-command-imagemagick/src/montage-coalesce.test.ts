import { expect, it } from "vitest";

import { runMagickCliSync, runMontageCliSync } from "./index.js";

for (const source of ["colors", "miff"] as const)
it.each([
  { operator: [], width: 2, pixels: "ff0000ff00000000ffffffff" },
  { operator: ["-coalesce"], width: 3, pixels: "ff0000ff0000ffffffff00000000ffffffff" },
  { operator: ["-layers", "coalesce"], width: 3, pixels: "ff0000ff0000ffffffff00000000ffffffff" },
  { operator: ["-layers", "Coalesce"], width: 3, pixels: "ff0000ff0000ffffffff00000000ffffffff" },
  { operator: ["-coalesce", "-reverse"], width: 3, pixels: "ff00000000ffffffffff0000ff0000ffffff" },
  { operator: ["-coalesce", "-flop"], width: 3, pixels: "ffffffff0000ff0000ffffff0000ffff0000" },
  { operator: ["-coalesce", "-coalesce"], width: 3, pixels: "ff0000ff0000ffffffff00000000ffffffff" },
  { operator: ["-coalesce", "-delete", "0"], width: 3, pixels: "ff00000000ffffffff", height: 1 },
  { operator: ["-coalesce", "+clone"], width: 3, pixels: "ff0000ff0000ffffffff00000000ffffffffff00000000ffffffff", height: 3 },
].filter(({ operator }) => source === "colors" || operator.length === 1 || operator[0] === "-layers"))(`coalesces positioned montage frames via sync, ${source}: $operator`, async ({ operator, width, pixels, height = 2 }) => {
  const frames = ["-background", "white",
    "(", "-size", "2x1", "xc:red", "-repage", "3x1+0+0", ")",
    "(", "-size", "1x1", "xc:blue", "-repage", "3x1+1+0", ")",
  ];
  const files = new Map<string, Uint8Array>();
  if (source === "miff") expect(runMagickCliSync([...frames, "frames.miff"], files).exitCode).toBe(0);
  const args = [...(source === "miff" ? ["-background", "white", "frames.miff"] : frames),
    ...operator, "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];

  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  expect(Buffer.from(output).subarray(0, header.length)).toEqual(header);
  expect(Buffer.from(output).subarray(header.length).toString("hex")).toBe(pixels);
});

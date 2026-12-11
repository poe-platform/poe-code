import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

const sourceRow = "1e506e285a78326482a0968cb4aaa0b9afa5c8beb4";
const monochromeRow = "000000000000000000ffffffffffffffffffffffff";

it.each([
  { name: "unchanged source", inputs: ["/in.ppm"], height: 3, pixels: sourceRow.repeat(3) },
  { name: "monochrome tile", inputs: ["/in.ppm", "-monochrome"], height: 3, pixels: monochromeRow.repeat(3) },
  { name: "grouped monochrome tile", inputs: ["(", "/in.ppm", "-monochrome", ")", "/in.ppm"], height: 6,
    pixels: monochromeRow.repeat(3) + sourceRow.repeat(3) },
  { name: "bilevel control", inputs: ["/in.ppm", "-type", "Bilevel"], height: 3, pixels: monochromeRow.repeat(3) },
])(`renders $name before montage layout via sync`, async ({ inputs, height, pixels }) => {
  const source = Buffer.concat([Buffer.from("P6\n7 3\n255\n"), Buffer.from(sourceRow.repeat(3), "hex")]);
  const args = [...inputs, "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];

  let output: Uint8Array;
  {
    const files = new Map([["/in.ppm", source]]);
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  expect(Buffer.from(output)).toEqual(Buffer.concat([
    Buffer.from(`P6\n7 ${height}\n255\n`), Buffer.from(pixels, "hex")
  ]));
});

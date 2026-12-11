import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

  it.each([
    { input: ["-size", "1x2", "gradient:red-blue", "-flip"], tile: "1x1", width: 1, height: 2, colors: ["blue", "red"] },
    { input: ["-size", "2x1", "xc:red"], tile: "1x1", width: 2, height: 1, colors: ["red", "red"] },
    { input: ["xc:red"], tile: "1x1", width: 1, height: 1, colors: ["red"] },
    { input: ["-size", "2x1", "xc:red", "-size", "1x1", "xc:blue"], tile: "2x1", width: 3, height: 1, colors: ["red", "red", "blue"] },
    { input: ["-size", "2x1", "xc:red", "+size", "xc:blue", "-reverse"], tile: "2x1", width: 3, height: 1, colors: ["blue", "red", "red"] },
    { input: ["-size", "2x1", "xc:red", "+size", "xc:blue", "-duplicate", "1,0"], tile: "3x1", width: 5, height: 1, colors: ["red", "red", "blue", "red", "red"] },
  ])(`sync: sizes montage inputs $input`, async ({ input, tile, width, height, colors }) => {
    const args = [...input, "-tile", tile, "-geometry", "+0+0", "png:-"];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([width, height]);
    expect([...decodeImage(output).data]).toEqual(colors.flatMap(color => color === "red" ? [255, 0, 0, 255] : [0, 0, 255, 255]));
  });

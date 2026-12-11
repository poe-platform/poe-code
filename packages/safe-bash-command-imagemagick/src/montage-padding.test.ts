import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

for (const geometry of [["+0+0"], ["1x1"], ["1x1+1+1", "1x1"], ["1x1+0+0"]]) {
  it(`sync: resets montage padding with ${geometry.join(" then ")}`, async () => {
    const args = [...geometry.flatMap(value => ["-geometry", value]), "-tile", "1x1", "xc:red", "-depth", "8", "png:-"];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    const image = decodeImage(output);
    expect([image.width, image.height]).toEqual([1, 1]);
    expect([...image.data]).toEqual([255, 0, 0, 255]);
  });
}

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runCompareCliSync } from "./index.js";

function ppm(): Uint8Array {
  return Uint8Array.from([...new TextEncoder().encode("P6\n3 9\n255\n"),
    ...Array.from({ length: 81 }, (_, i) => (7 * i + 1) % 256)]);
}

{

  async function run(options: string[]) {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["a.ppm", ppm()], ["diff.tiff", keep]]);

    const args = ["-metric", "RMSE", "a.ppm", "a.ppm", ...options, "diff.tiff"];

    const result = runCompareCliSync(args, files);
    const output = files.get("diff.tiff")!;
    return { result: { ...result, stderr: result.stderr.trim() }, output };
  }

  it(`sync compare writes TIFF planes while preserving pixels and status`, async () => {
    const baseline = await run([]);
    expect(baseline.result).toEqual({ exitCode: 0, stdout: "", stderr: "0 (0)" });
    const decoded = decodeImage(baseline.output);
    for (const [options, planar] of [
      [[], 1],
      [["-interlace", "Plane"], 2],
      [["-interlace", "pLaNe"], 2],
      [["-interlace", "Line"], 1],
      [["-interlace", "None"], 1],
      [["-interlace", "Plane", "+interlace"], 1],
      [["-interlace", "Plane", "-interlace", "None"], 1]
    ] as const) {
      const { result, output } = await run([...options]);
      expect(result).toEqual(baseline.result);
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const little = output[0] === 73, ifd = view.getUint32(4, little);
      const tags = new Map<number, number>();
      for (let i = 0; i < view.getUint16(ifd, little); i++) {
        const offset = ifd + 2 + i * 12;
        tags.set(view.getUint16(offset, little), view.getUint16(offset + 8, little));
      }
      expect(tags.get(284)).toBe(planar);
      expect(decodeImage(output)).toEqual(decoded);
    }
  });

}

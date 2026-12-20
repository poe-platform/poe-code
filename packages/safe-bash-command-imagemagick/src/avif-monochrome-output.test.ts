import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli } from "./index.js";

function properties(bytes: Uint8Array): { monochrome: boolean; channels: number } {
  let boxes = bytes;
  for (const name of ["meta", "iprp", "ipco"]) boxes = box(boxes, name).subarray(name === "meta" ? 4 : 0);
  return { monochrome: Boolean(box(boxes, "av1C")[2]! & 16), channels: box(boxes, "pixi")[4]! };
}

function box(bytes: Uint8Array, name: string): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset);
    expect(length).toBeGreaterThanOrEqual(8);
    expect(offset + length).toBeLessThanOrEqual(bytes.length);
    if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === name)
      return bytes.subarray(offset + 8, offset + length);
    offset += length;
  }
  throw new Error(`Missing ${name} box`);
}

// Recorded ImageMagick 7.1.2-37 Q8 WASM: P5 => av1C monochrome=1, pixi=1;
// P6 with the same samples => monochrome=0, pixi=3, at qualities 50/75/100.
// Check container properties and dimensions, not lossy compressed bytes.
for (const retained of [false, true]) for (const [magic, channels] of [["P5", 1], ["P6", 3]] as const) {
  it(`preserves ${magic} channel intent in AVIF, retained=${retained}`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [width, height] of [[8, 6], [9, 7]] as const) for (const solid of [false, true]) {
      const input = Buffer.concat([Buffer.from(`${magic}\n${width} ${height}\n255\n`),
        Uint8Array.from({ length: width * height * channels }, (_, i) => {
          const pixel = Math.floor(i / channels);
          return solid ? 137 : (pixel % width * 39 + Math.floor(pixel / width) * 21) % 256;
        })]);
      const files = new Map<string, Uint8Array>([["/in.pam", input]]);
      if (retained) await writeFuseFile(filesystem, "/in.pam", input);
      for (const quality of [50, 75, 100]) {
        expect(await runMagickCli(["/in.pam", "-quality", String(quality), "/out.avif"],
          retained ? { filesystem, cwd: "/" } : files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.avif") : files.get("/out.avif")!;
        expect(properties(output)).toEqual({ monochrome: channels === 1, channels });
        expect(decodeImage(output)).toMatchObject({ width, height, hasAlpha: false });
      }
    }
  });
}

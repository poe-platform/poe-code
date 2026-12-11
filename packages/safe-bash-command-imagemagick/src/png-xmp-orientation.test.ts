import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";

import { runMagickCliSync } from "./index.js";

// XMP-only orientation on an asymmetric two-pixel PNG.
const header = Buffer.from("00000002000000010802000000", "hex");
const synthetic = new Uint8Array(Buffer.concat([
  PNG_SIGNATURE, makeChunk("IHDR", header),
  makeChunk("iTXt", Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<r xmlns:t="http://ns.adobe.com/tiff/1.0/" t:Orientation="3"><note>雪</note></r>')),
  makeChunk("IDAT", deflateSync(Uint8Array.of(0, 255, 0, 0, 0, 0, 255))),
  makeChunk("IEND", new Uint8Array())
]));

// Pillow xmp_tags_orientation_exiftool.png at 9990410f002fe8e8667511e53f7454d71cb8fbda.
const pillow = new Uint8Array(readFileSync(new URL("./fixtures/png-xmp-orientation.png", import.meta.url)));
for (const [name, input] of [["attribute", synthetic], ["Pillow element", pillow]] as const) {

    it(`identifies PNG XMP orientation and normalizes it after auto-orient (sync, ${name})`, async () => {

      const files = new Map([["/input.png", input]]);
      const run = async (args: string[]) => {
        return runMagickCliSync(args, files);
      };
      const format = "%[orientation]";
      expect(await run(["identify", "-format", format, "/input.png"]))
        .toEqual({ exitCode: 0, stdout: "BottomRight", stderr: "" });
      expect(await run(["/input.png", "-auto-orient", "/output.png"]))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const output = files.get("/output.png")!;
      const decoded = decodeImage(output);
      const original = decodeImage(input);
      expect(decoded).toMatchObject({ width: original.width, height: original.height, orientation: 1 });
      const expected = new Uint8Array(original.data.length);
      for (let offset = 0; offset < expected.length; offset += 4) expected.set(original.data.subarray(offset, offset + 4), expected.length - offset - 4);
      expect(decoded.data).toEqual(expected);
      expect(new TextDecoder().decode(decoded.xmp)).toBe(new TextDecoder().decode(original.xmp)
        .replace('t:Orientation="3"', 't:Orientation="1"').replace('<tiff:Orientation>3</tiff:Orientation>', '<tiff:Orientation>1</tiff:Orientation>'));
      const verbose = await run(["identify", "-verbose", "/input.png"]);
      expect(verbose.exitCode).toBe(0);
      expect(verbose.stdout).toContain("Orientation: BottomRight");
      expect(await run(["identify", "-format", format, "/output.png"]))
        .toEqual({ exitCode: 0, stdout: "TopLeft", stderr: "" });
      expect(await run(["/output.png", "-auto-orient", "/again.png"]))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const again = files.get("/again.png")!;
      expect(decodeImage(again).data).toEqual(decoded.data);
    });

}

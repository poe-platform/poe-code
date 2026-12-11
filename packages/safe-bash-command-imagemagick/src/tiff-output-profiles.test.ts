import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

// Pillow Tests/images/invalid-exif-without-x-resolution.jpg at
// 9990410f002fe8e8667511e53f7454d71cb8fbda.
const input = new Uint8Array(readFileSync(new URL("./fixtures/image-ast/tiff/profiles.jpg", import.meta.url)));
const metadata = readImageMetadata(input);
function profiles(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
  const directory = view.getUint32(4, little), result = new Map<number, Uint8Array>();
  for (let i = 0; i < view.getUint16(directory, little); i++) {
    const at = directory + 2 + i * 12, tag = view.getUint16(at, little);
    if (![700, 33723, 34377].includes(tag)) continue;
    const count = view.getUint32(at + 4, little), start = count <= 4 ? at + 8 : view.getUint32(at + 8, little);
    result.set(tag, bytes.slice(start, start + count));
  }
  return result;
}
const variants = [[], ["-filter", "point", "-resize", "50%"], ["-strip"], ["+profile", "xmp"], ["+profile", "iptc"], ["+profile", "8bim"], ["+profile", "*"]];
// ImageMagick 7.1.2-35 Q16-HDRI recorded references.
const references = JSON.parse(readFileSync(new URL("./fixtures/tiff-output-native.json", import.meta.url), "utf8"));

  it(`preserves TIFF profiles through conversion, PNG and removal (sync)`, async () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("b7960b314cfcd89549e9e7546c1d1c47305d8f041e9d49764d32c145bcfd7a5a");

    const files = new Map([["/input.jpg", input]]);

    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    const read = (name: string) => files.get(name)!;
    expect(await run(["/input.jpg", "/input.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    for (const source of ["/input.jpg", "/input.png"]) for (const [index, options] of variants.entries()) {
      expect(await run([source, ...options, "/output.tif"])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = await read("/output.tif"), actual = profiles(output), expected = references[index];
      for (const [tag, name] of [[700, "xmp"], [34377, "photoshop"], [33723, "iptc"]] as const) {
        const bytes = actual.get(tag);
        expect(bytes ? createHash("sha256").update(bytes).digest("hex") : null).toBe(expected[name]);
      }
      expect(createHash("sha256").update(decodeImage(output).data).digest("hex"), `${source} ${options.join(" ")} pixels`).toBe(expected.rgbaHash);
      if (!options.length) {
        expect(actual.get(700)).toEqual(metadata.xmp);
        expect(actual.get(34377)).toEqual(metadata.photoshop);
      }
    }
    expect(await read("/input.jpg")).toEqual(input);
  });

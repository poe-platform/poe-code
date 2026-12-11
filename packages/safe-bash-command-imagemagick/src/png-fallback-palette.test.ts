import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodePngImage } from "@poe-code/image-ast";
import { runMagickCliSync } from "./index.js";

// WPT a785869af4629047f4ba3a2682c950f9cbb16d4c:
// css/CSS2/i18n/visuren/support/direction-unicode-bidi-012.png
// SHA256: 3c6459bafaffb8f2880f2ed3762cfda1530dc66a8ec4551b31ebe891da54ad44
const source = readFileSync(new URL("./fixtures/direction-unicode-bidi-012.png", import.meta.url));
const pixels = decodePngImage(source).data;

for (const depth of [undefined, 1, 2, 4, 8, 16])
for (const regardWarnings of [false, true]) {
  it(`keeps automatic palettes after depth ${depth} fallback, sync, regard=${regardWarnings}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const sentinel = new TextEncoder().encode("existing destination");
    const files = new Map<string, Uint8Array>([["/input.png", source], ["/output.png", sentinel]]);
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const argv = ["/input.png", ...(regardWarnings ? ["-regard-warnings"] : []),
      ...(depth === undefined ? [] : ["-define", `png:bit-depth=${depth}`]), "/output.png"];

    const result = runMagickCliSync(argv, files);
    const fallback = depth !== undefined && depth < 8;
    expect(result.exitCode).toBe(fallback && regardWarnings ? 1 : 0);
    expect(result.stderr).toBe(
      fallback ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : ""
    );
    const output = files.get("/output.png")!;
    const indexed = depth === undefined || fallback;
    expect(Array.from(output.subarray(24, 26))).toEqual([depth === 16 ? 16 : 8, indexed ? 3 : 2]);
    const decoded = decodePngImage(output);
    expect([decoded.width, decoded.height]).toEqual([559, 39]);
    expect(decoded.data).toEqual(pixels);
    if (indexed) expect(decoded.pngPalette!.bytes.length / 3).toBe(53);
    expect(Buffer.from(await readFuseFile(fs, "/input.png"))).toEqual(source);
    expect(files.get("/input.png")).toEqual(source);
  });
}

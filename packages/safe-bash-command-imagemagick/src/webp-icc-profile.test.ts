import { readImageMetadata, decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli } from "./index.js";

// Externally generated tagged PNG with an exact preserved ICC profile.
const input = readFileSync(new URL("./fixtures/append-icc-tagged.png", import.meta.url));
const profile = readImageMetadata(input).icc!;

for (const retained of [false, true]) for (const lossless of [false, true]) for (const animated of [false, true]) for (const density of [72, 144]) {
  it(`preserves exact ICC bytes in WebP (retained=${retained}, lossless=${lossless}, animated=${animated}, density=${density})`, async () => {
    expect(profile.length).toBeGreaterThan(128);
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", input);
    const result = await runConvertCli([
      "/in.png", ...(animated ? ["/in.png"] : []), "-define", `webp:lossless=${lossless}`,
      "-density", String(density), "-write", "/copy.webp", "/out.webp"
    ], retained ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    for (const path of ["/copy.webp", "/out.webp"]) {
      const output = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      expect(Buffer.from(output).includes(Buffer.from(profile))).toBe(true);
      // ImageMagick does not expose container profiles on decoded animation frames.
      if (animated) {
        expect(output[20]! & 32).toBe(32);
        expect(Buffer.from(output.subarray(30, 34)).toString()).toBe("ICCP");
        const size = new DataView(output.buffer, output.byteOffset).getUint32(34, true);
        expect(output.subarray(38, 38 + size)).toEqual(profile);
        for (const page of [0, 1]) expect(decodeImage(output, { page })).toMatchObject({ width: 3, height: 2 });
      }
      expect(readImageMetadata(output).icc).toEqual(profile);
    }
    expect(await runConvertCli(["/in.png", "-strip", "-define", `webp:lossless=${lossless}`, "/stripped.webp"],
      retained ? { filesystem:filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0 });
    const stripped = retained ? await readFuseFile(filesystem, "/stripped.webp") : files.get("/stripped.webp")!;
    expect(readImageMetadata(stripped).icc).toBeUndefined();
  });
}

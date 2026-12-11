import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

// ExifTool QuickTime.heic metadata fixture (commit 3d7a0538324e9b04aa8930201b007009491321d2).
// Both image payloads contain literal <dummy image data>.
const invalid = readFileSync(new URL("./fixtures/invalid-pixels.heic", import.meta.url));
const valid = new TextEncoder().encode("P3\n1 1\n255\n64 128 192\n");

  for (const options of [[], ["+ping"], ["-ping", "+ping"], ["+ping", "-ping"], ["-format", "%w"], ["+ping", "-format", "%w"], ["-ping", "+ping", "-format", "%w"],
    ["-format", "%m|%w|%h|%[profiles]"], ["-ping", "-format", "%w"], ["+ping", "-ping", "-format", "%w"],
    ["-verbose"], ["-format", "%[fx:mean]"]]) {
    for (const good of [false, true]) it(`validates identify pixels (sync, ${options.join(" ")}, valid=${good})`, async () => {
      const bytes = good ? valid : invalid, files = new Map([["/input.heic", bytes]]);

      const args = [...options, "/input.heic"];

      const result = runIdentifyCliSync(args, files);
      const metadataOnly = options.length === 0 || options.lastIndexOf("-ping") > options.lastIndexOf("+ping");
      if (good || metadataOnly) {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).not.toBe("");
        if (!good && options.includes("-format")) expect(result.stdout).toBe("1596");
      } else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toBe("");
      }
    });
  }

for (const orient of [false, true]) {
  it(`preserves destinations on invalid HEIC conversion (sync, orient=${orient})`, async () => {
    const previous = new TextEncoder().encode("keep"), files = new Map([["/input.heic", invalid], ["/output.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.heic", ...(orient ? ["-auto-orient"] : []), "/output.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(files.get("/output.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/output.png")).toEqual(previous);
  });
}

import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import cases from "./optimize-hidden-restore.json" with { type: "json" };

// Recorded with ImageMagick 7.1.2-35 and 7.1.2-37, including zero-alpha RGB.
for (const retained of [false, true]) {
  it.each(cases)(`preserves GIF restoration patches and hidden RGB: $name (retained=${retained})`, async fixture => {
    const input = Buffer.from(fixture.input, "hex");
    const files = new Map<string, Uint8Array>([["/in.gif", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) await writeFuseFile(filesystem, "/in.gif", input);
    const run = (args: string[]) => retained
      ? runMagickCli(args, { filesystem, cwd: "/" }) : runConvertCli(args, files);
    const read = (path: string) => retained ? readFuseFile(filesystem, path) : files.get(path)!;
    expect(await run(fixture.patchArgs)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(await read("/out.meta")).toString()).toBe(fixture.patch);
    if (fixture.expected) {
      expect(await run(fixture.args)).toMatchObject({ exitCode: 0, stderr: "" });
      for (const [path, hex] of Object.entries(fixture.expected)) {
        expect(Buffer.from(await read(path)).toString("hex"), path).toBe(hex);
      }
    }
  });
}

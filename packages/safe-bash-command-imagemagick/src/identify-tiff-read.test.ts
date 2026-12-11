import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

const original = readFileSync(new URL("./fixtures/image-ast/tiff/g4-multi.tiff", import.meta.url));
const invalid = new Uint8Array(original);
new DataView(invalid.buffer).setUint32(278, invalid.length + 100, true);

  for (const options of [[], ["-ping"], ["+ping"], ["-ping", "+ping"], ["+ping", "-ping"], ["-format", "%wx%h"], ["-verbose"]]) {
    for (const malformedDirectory of [false, true]) it(`honors TIFF read intent (sync, ${options.join(" ")}, malformed directory=${malformedDirectory})`, async () => {
      const input = invalid.slice();
      if (malformedDirectory) new DataView(input.buffer).setUint32(4, input.length - 1, true);
      const before = input.slice(), files = new Map([["/input.tiff", input]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.tiff", input);
      const args = [...options, "/input.tiff[0]"];

      const result = runIdentifyCliSync(args, files);
      const metadataOnly = !malformedDirectory && (options.length === 0 || options.lastIndexOf("-ping") > options.lastIndexOf("+ping"));
      expect(result.exitCode, result.stderr).toBe(metadataOnly ? 0 : 1);
      if (metadataOnly) {
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain("3307x4677");
      } else {
        expect(result.stderr).toContain(malformedDirectory ? "TIFF directory" : "Truncated TIFF strip or tile range");
        expect(result.stdout).toBe("");
      }
      expect(input).toEqual(before);
      expect(await readFuseFile(filesystem, "/input.tiff")).toEqual(before);
    });
  }
  for (const options of [[], ["-ping"], ["+ping", "-ping"]]) for (const selected of ["", "[2]"]) it(`preserves TIFF metadata (sync, ${selected}, ${options.join(" ")})`, async () => {

    const args = [...options, `/input.tiff${selected}`];
    const files = new Map([["/input.tiff", original]]);

    const result = runIdentifyCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(selected ? 1 : 3);
    expect(result.stdout).toContain("3307x4677");
  });

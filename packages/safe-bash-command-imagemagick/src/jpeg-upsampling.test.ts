import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { runMagickCli, runMagickCliSync } from "./index.js";
const cases: { baseline: string; progressive: string; on: string; off: string }[] = JSON.parse(readFileSync(new URL("../../image-ast/src/codecs/jpeg-upsampling-cases.json", import.meta.url), "utf8"));

for (const api of ["sync", "async", "retained"] as const) {
  it(`honors JPEG read-time fancy upsampling through ${api}`, async () => {
    const fixture = cases[0]!;
    for (const kind of ["baseline", "progressive"] as const) {
      const bytes = Buffer.from(fixture[kind], "base64");
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const files = new Map([["in.jpg", bytes]]);
      await writeFuseFile(fs, "/in.jpg", bytes);
      for (const mode of ["on", "off", "default"]) {
        const args = [...(mode === "default" ? ["-define", "jpeg:fancy-upsampling=off", "+define", "jpeg:fancy-upsampling"] : ["-define", `jpeg:fancy-upsampling=${mode}`]), "in.jpg", "PNG24:out.png"];
        const result = api === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, api === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = decodeImage(api === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        const expected = Buffer.from(mode === "off" ? fixture.off : fixture.on, "base64");
        expect(image.data).toEqual(new Uint8Array(expected));
      }
    }
  });
}

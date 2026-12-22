import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./fixtures/pam-gray-alpha-depth.json" with { type: "json" };

// Preserve full alpha precision instead of ImageMagick 7.1.2-35's unsigned-char
// truncation at depths 9–15. Depth-1 tuple naming has separate regression coverage.
for (const image of fixture.images) for (const execution of ["buffered", "sync", "retained"] as const) {
  it.each(image.cases)(`preserves ${image.tuple} PAM alpha at depth $depth with $options through ${execution}`, async test => {
    const input = Buffer.from(image.input, "hex");
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const args = ["/in.pam", "-depth", String(test.depth), ...test.options, "pam:/out.raw"];
    const result = execution === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, execution === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = Buffer.from(execution === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!);
    const header = Buffer.from(`P7\nWIDTH 3\nHEIGHT 2\nDEPTH ${image.channels}\nMAXVAL ${2 ** test.depth - 1}\nTUPLTYPE ${image.tuple}\nENDHDR\n`);
    expect(output).toEqual(Buffer.concat([header, Buffer.from(test.raster, "hex")]));
    if ("imageMagick71235Raster" in test && test.imageMagick71235Raster !== undefined) {
      expect(output.subarray(header.length).toString("hex")).not.toBe(test.imageMagick71235Raster);
    }
  });
}

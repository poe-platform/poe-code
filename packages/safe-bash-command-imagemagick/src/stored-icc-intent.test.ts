import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import profiles from "./icc-conversion-fixtures.json" with { type: "json" };
import fixtures from "./stored-icc-intent.json" with { type: "json" };

// Raw CMYKA MIFF inputs and RGBA results recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const cmyk = new Uint8Array(readFileSync(new URL("./fixtures/icc/default_cmyk.icc", import.meta.url)));
for (const mode of ["map", "retained"] as const) {
  for (const fixture of fixtures) {
    it(`uses stored Absolute intent for CMYK to ${fixture.target} at depth ${fixture.depth}, ${mode}`, async () => {
      const target = fixture.target === "gray" ? "default_gray.icc" : "srgb.icc";
      const files = new Map([
        ["/in.miff", new Uint8Array(Buffer.from(fixture.input, "hex"))],
        ["/cmyk.icc", cmyk],
        ["/target.icc", new Uint8Array(Buffer.from(profiles[target], "base64"))]
      ]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      if (mode === "retained") for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
      const cases: { before: string[]; between: string[]; after: string[]; expected: string }[] = [
        { before: [], between: [], after: [], expected: fixture.absolute },
        { before: [], between: ["-intent", "Perceptual"], after: [], expected: fixture.perceptual }
      ];
      if (fixture.depth === 8 && fixture.target === "srgb") cases.push(
        { before: ["-intent", "Perceptual"], between: [], after: [], expected: fixture.perceptual },
        { before: [], between: ["-intent", "Absolute"], after: [], expected: fixture.absolute },
        { before: [], between: ["+intent"], after: [], expected: fixture.perceptual },
        { before: [], between: ["-intent", "Absolute", "+intent"], after: [], expected: fixture.perceptual },
        { before: [], between: [], after: ["-intent", "Perceptual"], expected: fixture.absolute }
      );
      for (const { before, between, after, expected } of cases) {
        const args = [...before, "/in.miff", "-profile", "/cmyk.icc", ...between, "-profile", "/target.icc",
          ...after, "-depth", String(fixture.depth), "-endian", "MSB", "RGBA:/out.raw"];
        const result = mode === "map" ? await runConvertCli(args, files)
          : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        const output = mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(Buffer.from(output).toString("hex"), args.join(" ")).toBe(expected);
      }
    });
  }
}

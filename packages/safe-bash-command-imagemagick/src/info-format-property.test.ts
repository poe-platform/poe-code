import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const bytes = new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  for (const target of ["info:", "info:result.txt"]) {
    it.each([
      { format: "X%[format]Y", expected: "XX%[format]YY" },
      { format: "%[format]", expected: "%[format]" },
      { format: "%m|%[format]|%w\\n", expected: "PPM|%m|%[format]|%w\\n|3\n" },
      { format: "", expected: "" },
      { format: undefined, expected: "tile.ppm PPM 3x2 3x2+0+0 8-bit sRGB 67B 0.000u 0:00.000\n" }
    ])(`expands the active INFO template literally (${mode}, ${target}): $format`, async ({ format, expected }) => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/tile.ppm", bytes);
      const files = new Map([["tile.ppm", bytes]]);
      const args = ["tile.ppm", ...(format === undefined ? [] : ["-format", "old", "-format", format]), target];
      let result;
      if (mode === "command") {
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const status = await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
      } else {
        result = mode === "sync" ? runMagickCliSync(args, files)
          : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      }
      expect(result).toEqual({ exitCode: 0, stdout: target === "info:" ? expected : "", stderr: "" });
      if (target !== "info:") {
        const output = mode === "sync" || mode === "buffered" ? files.get("result.txt") : await readFuseFile(fs, "/result.txt");
        expect(new TextDecoder().decode(output)).toBe(expected);
      }
      expect(await readFuseFile(fs, "/tile.ppm")).toEqual(bytes);
    });
  }
}

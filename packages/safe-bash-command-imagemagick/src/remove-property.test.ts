import { readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runMogrifyCli } from "./index.js";

for (const mode of ["buffered", "retained", "command", "mogrify"]) {
  for (const property of ["comment", "label", "asset", "missing"]) {
    it(`removes only ${property} through ${mode}`, async () => {
      const fixture = readFileSync(new URL("./fixtures/property-source.png", import.meta.url));
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", fixture);
      const files = new Map([["/input.png", new Uint8Array(fixture)]]);
      const outputPath = mode === "mogrify" ? "/input.png" : "/output.png";
      const args = ["/input.png", "+set", property, outputPath];
      if (mode === "command") {
        expect(await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} }
        })).toMatchObject({ exitCode: 0 });
      } else {
        const result = mode === "mogrify"
          ? await runMogrifyCli(["+set", property, outputPath], { filesystem: fs, cwd: "/" })
          : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = mode === "buffered" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
      const metadata = readImageMetadata(output);
      expect(`${metadata.width}x${metadata.height}|${["comment", "label", "asset"].map(key => metadata.properties?.[key] ?? "").join("|")}`).toBe(`2x1|${property === "comment" ? "" : "old-note"}|${property === "label" ? "" : "old-label"}|${property === "asset" ? "" : "old-code"}`);
    });
  }
}

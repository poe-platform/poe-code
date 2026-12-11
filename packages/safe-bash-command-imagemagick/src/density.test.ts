import { readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

for (const extension of ["png", "jpg", "tiff"]) {
  const fixture = readFileSync(new URL(`./fixtures/density.${extension}`, import.meta.url));
  for (const mode of ["buffered", "retained", "command"]) {
    it.each([false, true])(`preserves both density axes in ${extension} (${mode}, flop=%s)`, async flop => {
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input", fixture);
      const files = new Map([["/input", new Uint8Array(fixture)]]);
      const path = `/output.${extension}`, args = ["/input", ...(flop ? ["-flop"] : []), path];
      if (mode === "command") {
        const result = await createMagickCommand().execute({ command: "magick", args: createCommandArguments(args).args,
          cwd: "/", env: {}, fs:fs, stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} } });
        expect(result).toMatchObject({ exitCode: 0 });
      } else {
        expect(await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = mode === "buffered" ? files.get(path)! : await readFuseFile(fs, path);
      expect(readImageMetadata(output).resolution).toEqual(extension === "png" ? { x: 5669, y: 2834, unit: "meter" } : { x: 144, y: 72, unit: "inch" });
      if (extension === "png") {
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        let physical: number[] | undefined;
        for (let offset = 8; offset + 12 <= output.length; offset += view.getUint32(offset) + 12) {
          if (view.getUint32(offset + 4) === 0x70485973) {
            physical = [view.getUint32(offset + 8), view.getUint32(offset + 12), output[offset + 16]!];
          }
        }
        expect(physical).toEqual([5669, 2834, 1]);
      }
    });
  }
}

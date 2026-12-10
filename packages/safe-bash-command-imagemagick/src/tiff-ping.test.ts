import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/g4-multi.tiff", import.meta.url));
for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const selected of [false, true]) {
    it(`reads exact Group4 page metadata (${mode}, selected=${selected})`, async () => {
      const files = new Map([["/input.tiff", input]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.tiff", input);
      const args = ["-ping", "-format", "%s:%n:%wx%h:%C:%[orientation]:%x:%y:%U\\n", `/input.tiff${selected ? "[1]" : ""}`];
      const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0, stderr: "", stdout: (selected ? [1] : [0, 1, 2]).map(page => `${page}:${selected ? 1 : 3}:3307x4677:Group4:TopLeft:400:400:PixelsPerInch\n`).join("") });
    });
  }
}

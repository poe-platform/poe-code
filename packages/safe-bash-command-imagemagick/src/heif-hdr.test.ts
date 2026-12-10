import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("../../image-ast/src/fixtures/avif/cicp-car-small.avif", import.meta.url));
for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) {
    it(`identifies AVIF HDR signaling without decoding (${command}, ${mode})`, async () => {
      const files = new Map([["/input.avif", avif]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.avif", avif);
      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format", "%[heic:cicp]|%[heic:clli]\\n", "/input.avif"];
      const runSync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;
      const run = command === "magick" ? runMagickCli : runIdentifyCli;
      const result = mode === "sync" ? runSync(args, files) : await run(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0, stdout: "9/16/0/1|769,75\n", stderr: "" });
    });
  }
}

import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("../../image-ast/src/fixtures/avif/mini.avif", import.meta.url));
// mini-classic.avif is mini.avif re-encoded by native ImageMagick 7.1.2-32.
const classic = readFileSync(new URL("./fixtures/mini-classic.avif", import.meta.url));
for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) for (const compact of [false, true]) {
    for (const coder of ["", "avif:", "heic:", "heif:", "png:"]) {
      it(`identifies HEIF coder aliases (${command}, ${mode}, compact=${compact}, ${coder})`, async () => {
        const bytes = compact ? avif : classic;
        const files = new Map([["/input.avif", bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.avif", bytes);
        const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
          "%m %wx%h %[profiles]", `${coder}/input.avif`];
        const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;
        const async = command === "magick" ? runMagickCli : runIdentifyCli;
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = mode === "command" ? { ...await (command === "magick" ? createMagickCommand() : createIdentifyCommand()).execute({
          command, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }), stdout, stderr } : mode === "sync" ? sync(args, files) : await async(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        if (coder === "png:") {
          expect(result.exitCode).toBe(1);
          expect(result.stdout).toBe("");
          expect(result.stderr).toContain("improper image header for PNG input");
        } else {
          const format = compact && coder ? coder.slice(0, -1).toUpperCase() : "AVIF";
          expect(result).toEqual({ exitCode: 0, stdout: `${format} 8x8 icc,xmp`, stderr: "" });
        }
      });
    }
  }
}

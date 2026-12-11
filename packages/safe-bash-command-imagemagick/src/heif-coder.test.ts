import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("./fixtures/image-ast/avif/mini.avif", import.meta.url));
// mini-classic.avif is mini.avif re-encoded by native ImageMagick 7.1.2-32.
const classic = readFileSync(new URL("./fixtures/mini-classic.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) for (const compact of [false, true]) {
    for (const coder of ["", "avif:", "heic:", "heif:", "png:"]) {
      it(`identifies HEIF coder aliases (${command}, sync, compact=${compact}, ${coder})`, async () => {
        const bytes = compact ? avif : classic;
        const files = new Map([["/input.avif", bytes]]);

        const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
          "%m %wx%h %[profiles]", `${coder}/input.avif`];
        const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

        const result = sync(args, files);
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

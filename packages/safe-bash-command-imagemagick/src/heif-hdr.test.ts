import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("./fixtures/image-ast/avif/cicp-car-small.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) {
    it(`identifies AVIF HDR signaling without decoding (${command}, sync)`, async () => {
      const files = new Map([["/input.avif", avif]]);

      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format", "%[heic:cicp]|%[heic:clli]\\n", "/input.avif"];
      const runSync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

      const result = runSync(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: "9/16/0/1|769,75\n", stderr: "" });
    });
  }

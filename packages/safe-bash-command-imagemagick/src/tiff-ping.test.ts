import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/image-ast/tiff/g4-multi.tiff", import.meta.url));

  for (const selected of [false, true]) {
    it(`reads exact Group4 page metadata (sync, selected=${selected})`, async () => {
      const files = new Map([["/input.tiff", input]]);

      const args = ["-ping", "-format", "%s:%n:%wx%h:%C:%[orientation]:%x:%y:%U\\n", `/input.tiff${selected ? "[1]" : ""}`];
      const result = runIdentifyCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stderr: "", stdout: (selected ? [1] : [0, 1, 2]).map(page => `${page}:${selected ? 1 : 3}:3307x4677:Group4:TopLeft:400:400:PixelsPerInch\n`).join("") });
    });
  }

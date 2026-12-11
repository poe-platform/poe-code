import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const name of ["demo", "demo:key"]) {
    it.each([
      { edits: ["-set", `option:${name}`, "amber"], output: "amber|amber|amber", warnings: [] },
      { edits: ["-set", name, "amber"], output: "amber||", warnings: [`option:${name}`, `artifact:${name}`] },
      { edits: ["-set", `option:${name}`, "amber", "-set", `artifact:${name}`, "blue"], output: "blue|amber|blue", warnings: [] },
      { edits: ["-set", `option:${name}`, "amber", "-set", name, "green"], output: "green|amber|amber", warnings: [] },
      { edits: ["-set", `option:${name}`, ""], output: "||", warnings: [] }
    ])(`resolves ${name} option and artifact namespaces (sync): $edits`, async ({ edits, output, warnings }) => {
      const args = ["xc:red", ...edits, "-format", `%[${name}]|%[option:${name}]|%[artifact:${name}]`, "info:-"];

      const files = new Map<string, Uint8Array>();
      let result;
      {
        result = runMagickCliSync(args, files);
      }
      expect(result).toEqual({
        exitCode: 0, stdout: output,
        stderr: warnings.map(key => `magick: unknown image property '%[${key}]'\n`).join("")
      });
    });
  }

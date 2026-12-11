import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const { before, after, expected } of [
    { before: ["xc:red", "xc:lime"], after: [], expected: "00ff00" },
    { before: ["xc:red", "xc:lime", "xc:blue"], after: [], expected: "ed1200" },
    { before: ["xc:red", "xc:lime", "xc:blue", "xc:white"], after: [], expected: "ed1200" },
    { before: ["xc:red", "xc:lime", "xc:blue", "xc:white", "xc:cyan"], after: [], expected: "ed1200" },
    { before: ["xc:red", "xc:lime", "xc:blue"], after: ["xc:white"], expected: "ed1200ffffff" },
    { before: ["xc:red", "xc:lime", "xc:blue", "xc:white", "xc:cyan"], after: ["xc:white"], expected: "ed1200ffffff" },
  ]) {
    it(`sync: composite replaces ${before.length} inputs and preserves ${after.length} later inputs`, async () => {
      const args = [...before, "-composite", ...after, "+append", "-depth", "8", "rgb:-"];
      const files = new Map<string, Uint8Array>();

      let output: Uint8Array;
      {
        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        output = result.stdoutBytes!;
      }
      expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
  }

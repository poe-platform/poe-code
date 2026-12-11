import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

  for (const setting of [false, true]) {
    it.each([["8:2", 4000], ["4x1", 4000], ["5:2", 3000]] as const)(`sync encodes delay %s (set=${setting})`, async (value, delay) => {
      const files = new Map<string, Uint8Array>();

      const args = setting ? ["xc:red", "xc:blue", "-set", "delay", value, "gif:-"]
        : ["-delay", value, "xc:red", "xc:blue", "gif:-"];
      const chunks: Uint8Array[] = [];
      const result = runMagickCliSync(args, files);
      expect(result.exitCode).toBe(0);
      const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
        ? Buffer.from(result.stdoutBytes) : Buffer.concat(chunks);
      expect(decodeImage(output, { animated: true }).delay).toEqual([delay, delay]);
      const extension = output.indexOf("NETSCAPE2.0");
      expect(extension).toBeGreaterThan(-1);
      expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, 0, 0, 0]);
    });
  }

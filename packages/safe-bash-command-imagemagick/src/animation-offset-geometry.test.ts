import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 rejects width plus offsets without a tick-rate field.

  for (const option of ["-delay", "-loop"]) {
    it.each(["12+1+2", "12 +1 +2", "12x25+1+2"])(`sync validates ${option} %s before emitting GIF bytes`, async value => {
      const args = [option, value, "xc:red", "xc:blue", "gif:-"];

      const files = new Map<string, Uint8Array>();
      const chunks: Uint8Array[] = [];

      const result = runMagickCliSync(args, files);
      const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
      if (value !== "12x25+1+2") {
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(`invalid argument for option '${option}'`);
        expect(output.byteLength).toBe(0);
        return;
      }
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(decodeImage(output, { animated: true }).delay).toEqual(option === "-delay" ? [480, 480] : [0, 0]);
      const extension = Buffer.from(output).indexOf("NETSCAPE2.0");
      expect(extension).toBeGreaterThan(-1);
      expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, option === "-loop" ? 11 : 0, 0, 0]);
    });
  }

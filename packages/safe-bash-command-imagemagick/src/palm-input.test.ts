import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: magick -size 8x2 xc:black xc:white +append -depth 1 bw.palm
const input = Buffer.from("00100002000240000100000000ff0000ff00ff00", "hex");
const expected = Buffer.from([...Array(8).fill(0), ...Array(8).fill(255), ...Array(8).fill(0), ...Array(8).fill(255)]);

  for (const filename of ["/bw.palm", "palm:/bw.palm"]) {
    it(`reads native one-bit Palm pixels from ${filename} (sync)`, async () => {
      const files = new Map<string, Uint8Array>([["/bw.palm", input]]);

      const args = [filename, "-depth", "8", "gray:-"];

      const result = runMagickCliSync(args, files);
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : [])).toEqual(expected);
    });
  }

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 600cs per frame, infinite GIF repetition.

  it.each(["12x0x2", "12x2"].flatMap(value => [
    { args: ["-delay", value, "xc:red", "xc:blue", "gif:-"] },
    { args: ["xc:red", "xc:blue", "-set", "delay", value, "gif:-"] },
  ]))(`sync reads the effective tick rate: $args`, async ({ args }) => {

    const files = new Map<string, Uint8Array>();
    const chunks: Uint8Array[] = [];

    const result = runMagickCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(decodeImage(output, { animated: true }).delay).toEqual([6000, 6000]);
    const extension = Buffer.from(output).indexOf("NETSCAPE2.0");
    expect(extension).toBeGreaterThan(-1);
    expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, 0, 0, 0]);
  });

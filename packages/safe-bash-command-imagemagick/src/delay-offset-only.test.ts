import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: offset-only geometry gives zero delay.

  it.each(["+1+2", "0"].flatMap(value => [
    { args: ["-delay", value, "xc:red", "xc:blue"] },
    { args: ["xc:red", "xc:blue", "-set", "delay", value] },
  ]))(`sync preserves zero GIF delay: $args`, async ({ args }) => {
    const argv = [...args, "gif:-"];

    const files = new Map<string, Uint8Array>();
    const chunks: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(decodeImage(output, { animated: true }).delay).toEqual([0, 0]);
    const extension = Buffer.from(output).indexOf("NETSCAPE2.0");
    expect(extension).toBeGreaterThan(-1);
    expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, 0, 0, 0]);
  });

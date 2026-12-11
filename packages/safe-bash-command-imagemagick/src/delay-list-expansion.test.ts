import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: delays in milliseconds, infinite GIF repetition.

  it.each([
    { args: ["xc:blue", "xc:red", "-delay", "%n", "xc:lime"], delays: [0, 0, 20] },
    { args: ["xc:blue", "xc:red", "-delay", "%[fx:n+6]", "xc:lime"], delays: [0, 0, 80] },
    { args: ["xc:blue", "xc:red", "-delay", "%[fx:u[1].r*10+3]", "xc:lime"], delays: [0, 0, 130] },
    { args: ["xc:blue", "xc:red", "-delay", "13", "xc:lime"], delays: [0, 0, 130] },
    { args: ["-delay", "%n", "xc:red", "xc:blue"], delays: [0, 0] },
    { args: ["-delay", "0", "xc:red", "xc:blue"], delays: [0, 0] },
  ])(`sync: expands delay against the current list: $args`, async ({ args, delays }) => {
    const argv = [...args, "gif:-"];

    const files = new Map<string, Uint8Array>();
    const chunks: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(decodeImage(output, { animated: true }).delay).toEqual(delays);
    const extension = Buffer.from(output).indexOf("NETSCAPE2.0");
    expect(extension).toBeGreaterThan(-1);
    expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, 0, 0, 0]);
  });

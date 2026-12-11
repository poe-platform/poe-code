import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

  it.each([
    { args: ["-set", "option:t", "12", "-loop", "%[option:t]", "xc:red", "xc:blue"], repeat: 11, delay: [0, 0] },
    { args: ["-set", "option:t", "12", "-loop", "12", "xc:red", "xc:blue"], repeat: 11, delay: [0, 0] },
    { args: ["xc:red", "xc:blue", "-set", "option:t", "12", "-loop", "%[option:t]"], repeat: 11, delay: [0, 0] },
    { args: ["-loop", "3", "xc:red", "+loop", "xc:blue"], repeat: 0, delay: [0, 0] },
    { args: ["-loop", "3", "xc:red", "xc:blue"], repeat: 2, delay: [0, 0] },
    { args: ["xc:red", "xc:blue"], repeat: 0, delay: [0, 0] },
    { args: ["-loop", "3", "-delay", "7", "xc:red", "-delay", "13", "xc:blue", "+loop"], repeat: 0, delay: [70, 130] },
    { args: ["-loop", "3", "xc:red", "+loop", "xc:blue", "-loop", "4"], repeat: 3, delay: [0, 0] }
  ])(`writes GIF repeat count $repeat for $args (sync)`, async ({ args, repeat, delay }) => {
    const argv = [...args, "gif:-"];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    const extension = output.indexOf("NETSCAPE2.0");
    expect(extension).toBeGreaterThan(-1);
    expect([...output.subarray(extension + 11, extension + 16)]).toEqual([3, 1, repeat, 0, 0]);
    expect(await sharp(output, { animated: true }).metadata()).toMatchObject({ pages: 2, delay });
    expect(await sharp(output, { animated: true }).raw().toBuffer())
      .toEqual(Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255));
  });

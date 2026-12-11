import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects +strip with status 1 and no output.

    it.each([
        { option: "+strip", grouped: false },
        { option: "+strip", grouped: true },
        { option: "-strip", grouped: false }
    ])(`sync: matches native $option status and info output (grouped=$grouped)`, async ({ option, grouped }) => {

        const args = [...(grouped ? ["("] : []), "xc:red", option,
            ...(grouped ? [")"] : []), "-format", "%wx%h", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect.soft(result.exitCode).toBe(option === "+strip" ? 1 : 0);
        expect.soft(result.stderr).toBe(option === "+strip"
            ? `magick: option deprecated, unable to execute '+strip' at CLI arg ${grouped ? 3 : 2}\n` : "");
        expect(result.stdout).toBe(option === "+strip" ? "" : "1x1");
    });

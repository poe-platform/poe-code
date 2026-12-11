import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, +bilateral-blur is deprecated; -bilateral-blur outputs 14202b506275.
const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);

    it.each([
        { option: "+bilateral-blur", grouped: false },
        { option: "+bilateral-blur", grouped: true },
        { option: "-bilateral-blur", grouped: false }
    ])(`sync: matches native $option status and output (grouped=$grouped)`, async ({ option, grouped }) => {
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", ...(grouped ? ["("] : []), option, "3x3+64+1",
            ...(grouped ? [")"] : []), "-depth", "8", "rgb:-"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(option === "+bilateral-blur" ? 1 : 0);
        expect.soft(result.stderr).toBe(option === "+bilateral-blur"
            ? `magick: option deprecated, unable to execute '+bilateral-blur' at CLI arg ${grouped ? 3 : 2}\n` : "");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : result.stdout)
            .toBe(option === "+bilateral-blur" ? "" : "14202b506275");
    });

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: +charcoal is deprecated; -charcoal outputs c0258a.
const input = Buffer.concat([Buffer.from("P6\n3 1\n255\n"), Buffer.from("13385d82a7ccf1163b", "hex")]);

    it.each(["+charcoal", "-charcoal"])(`sync: matches native %s status and output`, async option => {
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", option, "1x1", "-depth", "8", "gray:-"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(option === "+charcoal" ? 1 : 0);
        expect.soft(result.stderr).toBe(option === "+charcoal"
            ? "magick: option deprecated, unable to execute '+charcoal' at CLI arg 2\n" : "");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : result.stdout)
            .toBe(option === "+charcoal" ? "" : "c0258a");
    });

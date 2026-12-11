import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference output.
const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Uint8Array.from({ length: 45 }, (_, i) => (i * 73 + 19) % 256)]);

    it.each([
        { option: "+median", grouped: false },
        { option: "+median", grouped: true },
        { option: "-median", grouped: false }
    ])(`sync: matches native $option status and output (grouped=$grouped)`, async ({ option, grouped }) => {
        const files = new Map([["/in.ppm", input]]);

        const argv = ["-quiet", "/in.ppm", ...(grouped ? ["("] : []), option, "3",
            ...(grouped ? [")"] : []), "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(option === "+median" ? 1 : 0);
        expect.soft(result.stderr).toBe(option === "+median"
            ? `magick: option deprecated, unable to execute '+median' at CLI arg ${grouped ? 4 : 3}\n` : "");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : result.stdout)
            .toBe(option === "+median" ? "" : "355ca5ff5a59a2ffc9377dffa45958ffa4c836ff5aa3a5ff5a7ea2ff7c7b80ff7f597dff7f5658ff7cc533ff5aa3a2ff577ec4ff3259a2ff32569fff");
    });

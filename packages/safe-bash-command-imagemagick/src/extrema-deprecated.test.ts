import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference output.
const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Uint8Array.from([1, 2, 3, 1, 4, 2, 1, 4, 4, 3, 3, 2, 1, 3, 4].flatMap(i => [i * 40, i * 20, 255 - i * 30]))]);

    it.each([
        ...["-maximum", "+maximum", "-minimum", "+minimum"].flatMap(option =>
            [false, true].map(grouped => ({ option, grouped, expected: "" }))),
        { option: "Maximum", grouped: false, expected: "5028e1a050e1a050e1a050e1a050e1783ce1a050e1a050e1a050e1a050e1783ce1a050e1a050e1a050e1a050a5" },
        { option: "Minimum", grouped: false, expected: "2814c32814872814872814872814872814a52814872814872814872814872814a5281487281487281487783c87" }
    ])(`sync: matches native $option status and output (grouped=$grouped)`, async ({ option, grouped, expected }) => {
        const deprecated = option.startsWith("-") || option.startsWith("+");
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", ...(grouped ? ["("] : []),
            ...(deprecated ? [option] : ["-statistic", option, "3"]),
            ...(grouped ? [")"] : []), "-depth", "8", "rgb:-"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(deprecated ? 1 : 0);
        expect.soft(result.stderr).toBe(deprecated
            ? `magick: option deprecated, unable to execute '${option}' at CLI arg ${grouped ? 3 : 2}\n` : "");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : result.stdout)
            .toBe(expected);
    });

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: +enhance is deprecated; -enhance outputs 485c7a4b5f7d.
const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([70, 90, 120, 77, 97, 127])]);

    it.each([
        { option: "+enhance", grouped: false },
        { option: "+enhance", grouped: true },
        { option: "-enhance", grouped: false }
    ])(`sync: matches native $option status and output (grouped=$grouped)`, async ({ option, grouped }) => {

        const files = new Map([["/in.ppm", input]]);

        const args = [...(grouped ? ["("] : []), "/in.ppm", option,
            ...(grouped ? [")"] : []), "-depth", "8", "rgb:-"];
        const stdout: Uint8Array[] = [];
        let stderr = "";
        let exitCode: number;
        {
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        expect.soft(exitCode).toBe(option === "+enhance" ? 1 : 0);
        expect.soft(stderr).toBe(option === "+enhance"
            ? `magick: option deprecated, unable to execute '+enhance' at CLI arg ${grouped ? 3 : 2}\n` : "");
        expect(Buffer.concat(stdout).toString("hex")).toBe(option === "+enhance" ? "" : "485c7a4b5f7d");
    });

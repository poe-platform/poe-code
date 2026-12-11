import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty lists at -bilateral-blur, before later inputs.

    it.each(["before input", "after delete", "empty group", "after input", "without filter"])(`requires an image at bilateral-blur (%s, sync)`, async placement => {
        const images = ["in.ppm"];
        const args = placement === "before input" ? ["-bilateral-blur", "3x3+64+1", ...images]
            : placement === "after delete" ? ["xc:red", "-delete", "0", "-bilateral-blur", "3x3+64+1", "in.ppm"]
            : placement === "empty group" ? ["xc:red", "(", "-bilateral-blur", "3x3+64+1", "in.ppm", ")", "+append"]
            : placement === "without filter" ? images : [...images, "-bilateral-blur", "3x3+64+1"];
        args.push("-depth", "8", "rgb:-");

        const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);
        const files = new Map([["in.ppm", input]]);

        const stdout: Uint8Array[] = [];
        let stderr = "";

        let exitCode: number;
        {
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        const empty = placement !== "after input" && placement !== "without filter";
        expect.soft(exitCode).toBe(empty ? 1 : 0);
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-bilateral-blur'\n" : "");
        expect(Buffer.concat(stdout).toString("hex")).toBe(empty ? "" : placement === "without filter" ? "0a141e5a6e82" : "14202b506275");
    });

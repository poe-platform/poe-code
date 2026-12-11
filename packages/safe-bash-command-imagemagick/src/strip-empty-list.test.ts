import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty lists at -strip, before later inputs.

    it.each(["before input", "after delete", "empty group", "after input"])(`requires an image at strip (%s, sync)`, async placement => {
        const images = ["xc:red"];
        const args = placement === "before input" ? ["-strip", ...images]
            : placement === "after delete" ? ["xc:red", "-delete", "0", "-strip", "xc:red"]
            : placement === "empty group" ? ["xc:red", "(", "-strip", "xc:red", ")", "+append"]
            : [...images, "-strip"];
        args.push("-format", "%wx%h", "info:");

        const files = new Map<string, Uint8Array>();
        const stdout: Uint8Array[] = [];
        let stderr = "";

        let exitCode: number;
        {
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        const empty = placement !== "after input";
        expect.soft(exitCode).toBe(empty ? 1 : 0);
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-strip'\n" : "");
        expect(Buffer.concat(stdout).toString()).toBe(empty ? "" : "1x1");
    });

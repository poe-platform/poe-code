import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty lists at -sharpen, before later inputs.

    it.each(["before input", "after delete", "empty group", "after input"])(`requires an image at sharpen (%s, sync)`, async placement => {
        const images = ["xc:#50406080", "xc:#a08090c0", "+append"];
        const args = placement === "before input" ? ["-sharpen", "0x1", ...images]
            : placement === "after delete" ? ["xc:#50406080", "-delete", "0", "-sharpen", "0x1", "xc:#a08090c0"]
            : placement === "empty group" ? ["xc:#50406080", "(", "-sharpen", "0x1", "xc:#a08090c0", ")", "+append"]
            : [...images, "-sharpen", "0x1"];
        args.push("-depth", "8", "rgba:-");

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
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-sharpen'\n" : "");
        expect(Buffer.concat(stdout).toString("hex")).toBe(empty ? "" : "2c234b6fad8a98d1");
    });

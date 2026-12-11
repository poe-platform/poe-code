import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty lists at -despeckle, before later inputs.

    it.each(["before input", "after delete", "empty group", "after input"])(`requires an image at despeckle (%s, sync)`, async placement => {
        const images = ["xc:#32406080"];
        const args = placement === "before input" ? ["-despeckle", ...images]
            : placement === "after delete" ? ["xc:red", "-delete", "0", "-despeckle", "xc:#32406080"]
            : placement === "empty group" ? ["xc:red", "(", "-despeckle", "xc:#32406080", ")", "+append"]
            : [...images, "-despeckle"];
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
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-despeckle'\n" : "");
        expect(Buffer.concat(stdout).toString("hex")).toBe(empty ? "" : "22305070");
    });

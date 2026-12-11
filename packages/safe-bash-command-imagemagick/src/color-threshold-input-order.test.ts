import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["before input", "after delete", "after input"])(`requires an image at color-threshold (%s, sync)`, async placement => {
        const args = placement === "before input" ? ["-color-threshold", "black-white", "xc:red"]
            : placement === "after delete" ? ["xc:red", "+delete", "-color-threshold", "black-white", "xc:red"]
            : ["xc:red", "-color-threshold", "red-red"];
        args.push("-depth", "8", "gray:-");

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
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-color-threshold'\n" : "");
        expect(Buffer.concat(stdout).toString("hex")).toBe(empty ? "" : "ff");
    });

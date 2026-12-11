import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        [["xc:red", "-write", "saved.ppm", "-exit", "xc:blue", "later.ppm"], ["saved.ppm"], ""],
        [["xc:red", "-write", "saved.ppm", "-exit"], ["saved.ppm"], ""],
        [["xc:red", "-exit"], [], ""],
        [["-exit"], [], ""],
        [["xc:red", "-depth", "8", "-write", "rgb:-", "-exit", "xc:blue", "rgb:-"], [], "ff0000"],
        [["xc:red", "-write", "saved.ppm", "null:"], ["saved.ppm"], ""],
        [["xc:red", "-exit", "-not-an-option", "later.ppm"], [], ""],
        [["(", "xc:red", "-write", "saved.ppm", "-exit", ")", "later.ppm"], ["saved.ppm"], ""],
        [["xc:red", "-set", "comment", "-exit", "-depth", "8", "rgb:-"], [], "ff0000"],
        [["xc:red", "--", "-exit"], [], "", "magick: missing argument '--' at CLI arg 2\n"],
    ] as const)(`stops only at an exit option (sync): %j`, async (args, names, hex, error: string = "") => {
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(error ? 11 : 0);
        expect(result.stderr).toBe(error);
        const stdout = result.stdoutBytes ?? new TextEncoder().encode(result.stdout);
        expect(Buffer.from(stdout).toString("hex")).toBe(hex);
        const actualNames = [...files.keys()];
        expect(actualNames).toEqual(names);
        if (names.some(name => name === "saved.ppm")) {
            const saved = files.get("saved.ppm")!;
            expect(Buffer.from(saved).subarray(-6).toString("hex")).toBe("ffff00000000");
        }
    });

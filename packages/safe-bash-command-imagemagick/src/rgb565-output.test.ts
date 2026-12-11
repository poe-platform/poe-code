import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: RGB565 is read-only and falls back to PGM.
const input = Buffer.from("50360a3420320a3235350aff000000ff000000ffffffff000000ff8000fe0180804080", "hex");

    for (const write of [false, true]) {
        it(`sync: preserves RGB565 warning, status, literal destination and P5 bytes (${write ? "-write" : "output"})`, async () => {
            const args = ["in.ppm", "-depth", "8", ...(write ? ["-write", "rgb565:-", "null:"] : ["rgb565:-"])];
            const files = new Map<string, Uint8Array>([["in.ppm", input]]);

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            if ("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array) expect(result.stdoutBytes.length).toBe(0);
            expect(result.stderr).toContain("no encode delegate for this image format `RGB565'");
            expect(Buffer.from(files.get("rgb565:-")!).toString("hex"))
                .toBe("50350a3420320a3235350a36b612ff00924052");
        });
    }
    it(`sync: keeps RGB stdout output working`, async () => {
        const args = ["in.ppm", "-depth", "8", "rgb:-"];
        const files = new Map<string, Uint8Array>([["in.ppm", input]]);

        const stdout = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes).toString("hex") : stdout)
            .toBe("ff000000ff000000ffffffff000000ff8000fe0180804080");
        expect([...files.keys()]).toEqual(["in.ppm"]);
    });

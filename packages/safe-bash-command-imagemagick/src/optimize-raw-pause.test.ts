import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete raw RGBA stdout.

    for (const depth of [8, 16]) it.each([
        { operation: "Optimize", second: "red", hex: "ff0000ff00000000" },
        { operation: "OptimizeFrame", second: "red", hex: "ff0000ffffffff00" },
        { operation: "Optimize", second: "none", hex: "ff0000ff00000000" },
        { operation: "OptimizeFrame", second: "lime", hex: "ff0000ff00ff00ff" }
    ])(`sync: $operation red/$second raw frames at depth ${depth}`, async ({ operation, second, hex }) => {
        const argv = ["-size", "1x1", "xc:red", `xc:${second}`, "-layers", operation, "-depth", String(depth), "-endian", "MSB", "rgba:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(depth === 8 ? hex
            : Array.from(Buffer.from(hex, "hex"), byte => byte.toString(16).padStart(2, "0").repeat(2)).join(""));
    });

    it.each(["Optimize", "OptimizeFrame"])(`sync: %s retains pause timing and canvas`, async operation => {
        const argv = ["-size", "3x2", "-delay", "7", "xc:red", "-delay", "13", "xc:red", "-delay", "21", "xc:lime",
            "-layers", operation, "-format", "%wx%h %g %T %D;", "info:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("3x2 3x2+0+0 7 None;1x1 3x2-1-1 13 None;3x2 3x2+0+0 21 None;");
    });

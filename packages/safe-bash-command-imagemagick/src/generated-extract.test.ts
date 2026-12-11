import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference results.

    it.each([
        { input: "gradient:red-blue", size: "3x2", extract: "2x1+1+1", geometry: "2x1", hex: "3612" },
        { input: "gradient:red-blue", size: "3x2", extract: "2x1", geometry: "2x1", hex: "3612" },
        { input: "gradient:red-blue[2x1+1+1]", size: "3x2", geometry: "2x1", hex: "3612" },
        { input: "radial-gradient:red-blue", size: "3x2", extract: "2x1+1+1", geometry: "2x1", hex: "1212" },
        { input: "xc:red", size: "3x2", extract: "1x1+9+9", geometry: "1x1", hex: "36" },
        { input: "canvas:red", size: "3x2", extract: "1x1+9+9", geometry: "1x1", hex: "36" },
        { input: "gradient:red-blue", size: "2x1", geometry: "2x1", hex: "3612" },
        { input: "xc:red", size: "2x1", geometry: "2x1", hex: "3636" },
    ])(`sync generates $input with extraction $extract`, async ({ input, size, extract, geometry, hex }) => {
        const files = new Map<string, Uint8Array>([["/out.raw", Buffer.from("KEEP")]]);

        const argv = ["-size", size, ...(extract ? ["-extract", extract] : []), input,
            "-format", "%wx%h|%g", "-write", "info:", "-depth", "8", "gray:/out.raw"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(`${geometry}|${geometry}+0+0`);
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });

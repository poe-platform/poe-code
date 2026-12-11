import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, starting with ordinary RGBA8 PAM pixels.

    it.each([
        { opacity: 37, multiply: true, depth: 8, pixel: "00000091" },
        { opacity: 37, multiply: false, depth: 16, pixel: "00000000000030a9" },
        { opacity: 37, multiply: false, depth: 8, pixel: "00000030" },
        { opacity: 100, multiply: false, depth: 16, pixel: "0000000000008383" },
    ])(`retains fractional shadow opacity $opacity, multiply=$multiply, depth=$depth (sync)`, async ({ opacity, multiply, depth, pixel }) => {
        const input = Uint8Array.from([
            ...new TextEncoder().encode("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            19, 56, 93, 131,
        ]);
        const files = new Map([["/in.pam", input]]);

        const args = ["/in.pam", "-background", "black", "-shadow", `${opacity}x0+0+0`,
            ...(multiply ? ["-channel", "A", "-evaluate", "multiply", "3", "+channel"] : []),
            "-depth", String(depth), "-endian", "MSB", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixel);
    });

import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, row-major RGBA8.

    it.each([
        ["Atop", "411f0f60", "d0f5b661e33704960894f10d488355dfb9bc432df92c49cf40486c65914c6541"],
        ["SrcAtop", "411f0f60", "d0f5b661e33704960894f10d488355dfb9bc432df92c49cf40486c65914c6541"],
        ["DstAtop", "0505060d", "d0f0e4f2e30c6b404696b34bfeb4cf719e405fe7fe6222d9e0584d0fd76d7688"],
        ["Over", "a4533268", "8afa5d6cceff8ef337955287c79b91c44bc9557c40fd782c7b8559265091b121"]
    ])(`matches native vignette %s (sync)`, async (compose, corner, hash) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["-size", "7x5", "xc:#3169af80", "-background", "#b4502060", "-compose", compose,
            "-vignette", "0x1+1+1", "-depth", "8", "rgba:/output.raw"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/output.raw")!;
        expect(output.length).toBe(7 * 5 * 4);
        expect(Buffer.from(output.slice(0, 4)).toString("hex")).toBe(corner);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });

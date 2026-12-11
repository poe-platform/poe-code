import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw row-major RGBA8.

    it.each([
        ["DstOver", "#3169af80", "#b4502060", "a0450e2cb6797abaede6dfd0e950a79416210c094ff356bdf330e61ee59a3cf0"],
        ["Over", "#3169af80", "#b4502060", "8afa5d6cceff8ef337955287c79b91c44bc9557c40fd782c7b8559265091b121"],
    ] as const)(`matches native vignette %s with %s on %s (sync)`, async (compose, source, background, digest) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", sentinel]]);

        const args = ["-size", "7x5", `xc:${source}`, "-background", background,
            "-compose", compose, "-vignette", "0x1+1+1", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        const output = files.get("/out")!;
        expect(output).toHaveLength(7 * 5 * 4);
        expect(createHash("sha256").update(output).digest("hex")).toBe(digest);
    });

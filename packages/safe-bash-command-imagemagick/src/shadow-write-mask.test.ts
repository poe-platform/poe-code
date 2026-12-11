import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI write-mask shadow pixels.

    for (const clear of [false, true]) it.each([
        ["black", ["-write-mask", "xc:black"], true, "d0402000"],
        ["white", ["-write-mask", "xc:white"], true, "d0402000"],
        ["absent", [], true, "d0402066"],
        ["black without shadow", ["-write-mask", "xc:black"], false, "50609080"],
        ["cleared before shadow", ["-write-mask", "xc:white", "+write-mask"], true, "d0402066"],
    ] as const)(`matches %s write-mask shadow pixels (sync, clear afterward: ${clear})`, async (_name, mask, shadow, pixel) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", sentinel]]);

        const args = ["xc:#50609080", ...mask,
            "-background", "#d04020", ...(shadow ? ["-shadow", "80x0+0+0"] : []), ...(clear ? ["+write-mask"] : []),
            "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(pixel);
    });

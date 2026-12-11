import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI retains the region mask without adding RGBA samples.

    for (const operation of [["-flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "flatten"], ["-layers", "mosaic"]]) {
        it.each(["active", "cleared", "absent"])(`sync: ${operation.join(" ")} with %s region`, async region => {
            const files = new Map<string, Uint8Array>();

            const argv = ["-size", "5x4", "xc:steelblue",
                ...(region === "absent" ? [] : ["-region", "3x2+1+1"]), ...operation,
                ...(region === "cleared" ? ["+region"] : []),
                "-depth", "8", "-write", "rgba:/pixels", "-format", "%[channels]", "-write", "info:/channels",
                "-separate", "-format", "%n;", "info:/separated"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            for (const [path, expected] of [
                ["/channels", new TextEncoder().encode(region === "active" ? "srgba 5.0" : "srgba 4.0")],
                ["/pixels", Uint8Array.from(Array.from({ length: 20 }, () => [70, 130, 180, 255]).flat())],
                ["/separated", new TextEncoder().encode("4;4;4;4;")]
            ] as const) {
                const bytes = files.get(path)!;
                expect(bytes).toEqual(expected);
            }
        });
    }

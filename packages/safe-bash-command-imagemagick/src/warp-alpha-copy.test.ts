import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: copied intensity is 0x4b; enabled alpha is 0x60.

    for (const alpha of ["Copy", "On"]) {
        for (const extraction of [["-alpha", "extract"], ["-channel", "A", "-separate", "+channel"]]) {
            it.each([[], ["-swirl", "0"], ["-implode", "0"], ["-swirl", "105"], ["-implode", "1.25"]]
                .flatMap(warp => [1, 3].map(size => ({ warp, size }))))(
                `sync: alpha ${alpha} survives $warp at $size x $size before ${extraction.join(" ")}`,
                async ({ warp, size }) => {
                    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

                    const args = ["-size", `${size}x${size}`, "xc:#80402060", "-alpha", alpha, ...warp, ...extraction, "-depth", "8", "gray:/out"];
                    const stderr = "";
                    const result = runConvertCliSync(args, files);
                    expect(result, stderr).toMatchObject({ exitCode: 0 });
                    const output = files.get("/out")!;
                    expect([...output]).toEqual(Array(size * size).fill(alpha === "Copy" ? 0x4b : 0x60));
                }
            );
        }
    }

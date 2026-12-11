import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: composition retains fractional alpha until export.

    for (const compose of [[], ["-compose", "Over"]]) {
        it.each([false, true])(`retains fractional extent alpha (sync, ${compose.join(" ") || "default"}, identity=%s)`, async identity => {
            const args = ["xc:#1ea6c490", "-background", "#bd355670",
                ...(identity ? ["-evaluate", "multiply", "1"] : []), ...compose, "-extent", "1x1",
                "-format", "%[fx:a]", "-write", "info:",
                "-channel", "A", "-evaluate", "subtract", "75%", "-evaluate", "multiply", "100", "+channel",
                "-depth", "16", "-endian", "MSB", "rgba:/out.rgba"];
            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe("0.755894");
            const output = files.get("/out.rgba")!;
            expect(Buffer.from(output).toString("hex")).toBe("467d89f5a8d69697");
        });
    }

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, RGBA8 output.

    for (const evaluate of [false, true]) {
        it.each([
            { compose: "Over", channel: "A", pixel: "208040b0" },
            { compose: "Over", channel: "R", pixel: "37804060" },
            { compose: "Over", channel: "", pixel: "37809db0" },
            { compose: "Copy", channel: "A", pixel: "20804080" },
            { compose: "Copy", channel: "R", pixel: "40804060" },
            { compose: "Copy", channel: "", pixel: "4080c080" },
        ])(`sync: extent $compose selects $channel (evaluate=${evaluate})`, async ({ compose, channel, pixel }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const args = ["-size", "4x3", "xc:#4080c080", ...(evaluate ? ["-evaluate", "Add", "0"] : []),
                "-background", "#20804060", "-compose", compose, ...(channel ? ["-channel", channel] : []),
                "-extent", "6x5", "+channel", "+repage", "-depth", "8", "-write", "rgba:/canvas",
                "-crop", "1x1+0+0", "rgba:/out"];

            const result = runMagickCliSync(args, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr })
                .toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(pixel);
            const canvas = files.get("/canvas")!;
            expect(Buffer.from(canvas).toString("hex")).toBe(Array.from({ length: 30 }, (_, i) =>
                i % 6 < 4 && Math.floor(i / 6) < 3 ? pixel : "20804060").join(""));
        });
    }

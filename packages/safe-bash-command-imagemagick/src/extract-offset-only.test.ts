import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves offset-only reads of self-describing images.
const inputs = {
    pgm: new TextEncoder().encode("P2\n3 2\n255\n10 20 30\n40 50 60\n"),
    png: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAAAAAC4HznGAAAAEElEQVR4nGPgEpFj0DCyAQACdADTfkxjGgAAAABJRU5ErkJggg==", "base64"),
};

    for (const [format, input] of Object.entries(inputs)) {
        it.each([
            { extract: "+1+0", geometry: "3x2|3x2+0+0", hex: "0a141e28323c" },
            { extract: "+0+1", geometry: "3x2|3x2+0+0", hex: "0a141e28323c" },
            { extract: "-1-1", geometry: "3x2|3x2+0+0", hex: "0a141e28323c" },
            { extract: "+9+9", geometry: "3x2|3x2+0+0", hex: "0a141e28323c" },
            { extract: "2x1+1+1", geometry: "2x1|3x2+1+1", hex: "323c" },
            { extract: undefined, geometry: "3x2|3x2+0+0", hex: "0a141e28323c" },
        ])(`sync ${format} read with -extract $extract`, async ({ extract, geometry, hex }) => {
            const files = new Map<string, Uint8Array>([[`/in.${format}`, input], ["/out.raw", new TextEncoder().encode("KEEP")]]);

            const args = [...(extract === undefined ? [] : ["-extract", extract]), `/in.${format}`,
                "-format", "%wx%h|%g", "-write", "info:", "-depth", "8", "gray:/out.raw"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(geometry);
            const output = files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        });
    }

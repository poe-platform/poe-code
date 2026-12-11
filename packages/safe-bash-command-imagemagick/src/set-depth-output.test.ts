import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI writes 16-bit samples for all three depth forms.

    for (const format of ["ppm", "miff"] as const) {
        it.each([
            { options: [], depth: 8 },
            { options: ["-depth", "16"], depth: 16 },
            { options: ["-set", "depth", "16"], depth: 16 },
            { options: ["-set", "option:depth", "16"], depth: 16 },
        ])(`encodes requested ${format} depth in files and stdout (sync): $options`, async ({ options, depth }) => {
            const pixels = Uint8Array.from({ length: 144 }, (_, index) => (index * 67 + 19) % 256);
            const input = Buffer.concat([Buffer.from("P6\n8 6\n255\n"), pixels]);
            const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

            const args = ["/in.ppm", ...options, "-write", `${format}:/mid`, `${format}:-`];

            const chunks: Uint8Array[] = [];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const stdout = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
            const saved = files.get("/mid")!;
            for (const bytes of [saved, stdout]) {
                const headerEnd = format === "miff" ? bytes.indexOf(26) + 1
                    : bytes.indexOf(10, bytes.indexOf(10, bytes.indexOf(10) + 1) + 1) + 1;
                const header = new TextDecoder().decode(bytes.subarray(0, headerEnd));
                expect(header).toContain(format === "miff" ? `depth=${depth}\n` : `\n${depth === 16 ? 65535 : 255}\n`);
                const expected = depth === 16 ? Uint8Array.from([...pixels].flatMap(value => [value, value])) : pixels;
                expect(Buffer.from(bytes.subarray(headerEnd))).toEqual(Buffer.from(expected));
                const decoded = decodeImage(bytes);
                expect([decoded.width, decoded.height]).toEqual([8, 6]);
                expect(decoded.data).toEqual(Uint8Array.from([...pixels].flatMap((value, index) => index % 3 === 2 ? [value, 255] : [value])));
            }
        });
    }

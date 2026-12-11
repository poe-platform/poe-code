import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick Q16-HDRI emits these PNM bytes inside MagickImage[].
for (const unique of [false, true]) {
    const pixels = unique ? [255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255] : [255, 255, 0, 0, 0, 0];
    const expected = new Uint8Array([...new TextEncoder().encode(`P6\n${unique ? 2 : 1} 1\n65535\n`), ...pixels]);

        for (const write of [false, true]) for (const output of ["h:-", "H:/image.bin", "/image.h"]) {
            it(`writes a C byte array (sync, ${output}, write=${write}, unique=${unique})`, async () => {

                const files = new Map<string, Uint8Array>();
                const args = ["xc:red", ...(unique ? ["xc:blue", "+append", "-unique-colors"] : []), ...(write ? ["-write", output, "null:"] : [output])];
                let stdout = "", stderr = "";
                {
                    const result = runConvertCliSync(args, files);
                    expect(result.exitCode).toBe(0);
                    stdout = result.stdoutBytes ? new TextDecoder().decode(result.stdoutBytes) : result.stdout;
                    stderr = result.stderr;
                }
                expect(stderr).toBe("");

                const path = output === "/image.h" ? output : "/image.bin";
                const text = output === "h:-" ? stdout
                    : new TextDecoder().decode(files.get(path));
                expect(text).toMatch(/static const unsigned char\s+MagickImage\[\]\s*=\s*\{/);
                expect(text.trimEnd().endsWith("};")).toBe(true);
                const bytes = Uint8Array.from([...text.matchAll(/0x([0-9a-fA-F]{2})/g)], match => Number.parseInt(match[1]!, 16));
                expect(bytes).toEqual(expected);
            });
        }

}

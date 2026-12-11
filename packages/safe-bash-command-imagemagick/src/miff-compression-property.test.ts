import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const pixels = Uint8Array.from({ length: 144 }, (_, i) => (i * 67 + 19) % 256);
const source = Buffer.concat([Buffer.from("P6\n8 6\n255\n"), pixels]);

    for (const output of ["final", "-write", "+write"] as const) {
        it(`keeps MIFF compression properties separate from packet encoding in sync, ${output}`, async () => {
            for (const setting of [[], ["-compress", "RLE"], ["-set", "compression", "RLE"], ["-set", "option:compression", "RLE"], ["-set", "compression", "RLE", "+set", "compression"]]) {
                const files = new Map([["in.ppm", source]]);

                const args = ["in.ppm", ...setting, ...(output === "final" ? ["miff:-"] : [output, "out.miff", "null:"])];

                const result = runMagickCliSync(args, files);
                expect(result.exitCode).toBe(0);
                const bytes = output === "final" ? "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array()
                    : files.get("out.miff")!;
                const encoded = bytes;
                const end = encoded.indexOf(26) + 1;
                const property = setting.length === 3 && setting[1] === "compression";
                const compressed = setting[0] === "-compress";
                const header = new TextDecoder().decode(encoded.subarray(0, end));
                expect(header).toContain(property ? "compression={RLE}" : `compression=${compressed ? "RLE" : "None"}`);
                const raster = compressed ? Uint8Array.from(Array.from({ length: 48 }, (_, i) => [...pixels.subarray(i * 3, i * 3 + 3), 0]).flat()) : pixels;
                expect([...encoded.subarray(end)]).toEqual([...raster]);

            }
        });
    }

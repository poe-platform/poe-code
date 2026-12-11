import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([false, true])(`decodes bare histogram stdout as a MIFF plot (sync, palette=%s)`, async palette => {
        const input = Buffer.concat([Buffer.from("P6\n12 8\n255\n"), Buffer.from(Array.from({ length: 288 }, (_, i) => (i * 53 + i * i * 7) % 256))]);
        const source = palette ? ["in.ppm", "+dither", "-colors", "5", "-unique-colors"] : ["-size", "2x1", "xc:red"];
        const outputs: Buffer[] = [];
        for (const destination of ["histogram:-", "histogram:ppm:-"]) {

            const files = new Map([["in.ppm", input]]);

            const args = [...source, destination];
            {
                const result = runConvertCliSync(args, files);
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stderr).toBe("");
                expect(result.stdoutBytes).toBeDefined();
                outputs.push(Buffer.from(result.stdoutBytes!));
            }
        }
        expect(await sharp(outputs[0]!).metadata()).toMatchObject({ format: "miff", width: 256, height: 200 });
        expect(await sharp(outputs[0]!).removeAlpha().raw().toBuffer()).toEqual(await sharp(outputs[1]!).removeAlpha().raw().toBuffer());
    });

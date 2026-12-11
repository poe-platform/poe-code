import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const option of ["-resize", "-scale", "-sample", "-thumbnail", "-adaptive-resize"]) {
        it.each(["bogus", "3xinvalid", "", "3/2", "2+1+2", "2+0", "2-1-2"])(`rejects ${option} %s without replacing output (sync)`, async geometry => {
            const pixels = Uint8Array.from({ length: 96 }, (_, i) => i % 4 === 3 ? 255 : (Math.floor(i / 4) + 1) * 10);
            const input = await sharp(pixels, { raw: { width: 6, height: 4, channels: 4 } }).png().toBuffer();
            const files = new Map([["/in.png", input]]);

            const readOutput = async () => files.get("/out.png");
            const run = async (value: string) => {
                const args = ["/in.png", option, value, "/out.png"];
                return runMagickCliSync(args, files);
            };
            const fresh = await run(geometry);
            expect(fresh.exitCode).toBe(1);
            expect(fresh.stderr).toContain(`invalid argument for option '${option}'`);
            expect(await readOutput()).toBeUndefined();

            expect((await run("3x2")).exitCode).toBe(0);
            const original = decodeImage((await readOutput())!);
            expect([original.width, original.height]).toEqual([3, 2]);
            const existing = await run(geometry);
            expect(existing.exitCode).toBe(1);
            expect(existing.stderr).toContain(`invalid argument for option '${option}'`);
            const output = decodeImage((await readOutput())!);
            expect([output.width, output.height]).toEqual([3, 2]);
            expect(output.data).toEqual(original.data);
        });
    }

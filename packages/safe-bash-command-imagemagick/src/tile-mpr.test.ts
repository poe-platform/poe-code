import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it(`sync: tiles an in-memory register without changing or persisting it`, async () => {
        const colors = [[255, 0, 0, 255], [0, 255, 0, 255]];
        const pattern = await sharp(new Uint8Array(colors.flat()), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const files = new Map([["/pattern.png", pattern]]);

        const read = (path: string) => files.get(path)!;
        const run = async (argv: string[]) => {
            return runConvertCliSync(argv, files);
        };
        const save = ["/pattern.png", "-write", "mpr:Saved", "+delete"];
        for (const args of [
            [...save, "-size", "5x3", "tile:mpr:Saved"],
            ["(", ...save, ")", "-size", "5x3", "TILE:MPR:Saved"],
            [...save, "-size", "5x3", "--", "tile:mpr:Saved"],
            ["-size", "5x3", "tile:/pattern.png"],
        ]) {
            const result = await run([...args, "/out.png"]);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const image = decodeImage(await read("/out.png"));
            expect([image.width, image.height]).toEqual([5, 3]);
            expect([...image.data]).toEqual(Array.from({ length: 15 }, (_, index) => colors[(index % 5) % 2]!).flat());
        }
        const result = await run([...save, "-size", "5x3", "tile:mpr:Saved", "-negate", "+delete", "mpr:Saved", "/out.png"]);
        expect(result.exitCode).toBe(0);
        const original = decodeImage(await read("/out.png"));
        expect([original.width, original.height]).toEqual([2, 1]);
        expect([...original.data]).toEqual(colors.flat());
        const output = await read("/out.png");
        for (const args of [
            ["-size", "5x3", "tile:mpr:Saved"],
            [...save, "-size", "5x3", "tile:mpr:missing"],
            [...save, "tile:mpr:Saved"],
        ]) {
            expect((await run([...args, "/out.png"])).exitCode).toBe(1);
            expect(await read("/out.png")).toEqual(output);
        }
        const names = [...files.keys()].map(path => path.slice(1));
        expect(names.sort()).toEqual(["out.png", "pattern.png"]);
    });

import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli } from "./index.js";

for (const retained of [false, true]) {
    it.each([
        { scalar: ".5%", red: [100, 8, 0] },
        { scalar: "50%", red: [255, 255, 0] },
    ])(`-color-matrix reads $scalar as an unscaled scalar, retained=${retained}`, async ({ scalar, red }) => {
        const bytes = await sharp(new Uint8Array([200, 21, 62, 128, 15, 99, 51, 255, 0, 0, 0, 200]), {
            raw: { width: 3, height: 1, channels: 4 }
        }).png().toBuffer();
        const files = new Map([["/in.png", bytes]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", bytes);
        const result = await runMagickCli(["/in.png", "-color-matrix", scalar, "/out.png"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual([red[0], 21, 62, 128, red[1], 99, 51, 255, red[2], 0, 0, 200]);
    });
}

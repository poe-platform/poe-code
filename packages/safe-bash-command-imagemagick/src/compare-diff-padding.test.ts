import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync } from "./index.js";

for (const route of ["buffered", "retained", "sync"] as const)
for (const reversed of [false, true])
it(`fills the difference canvas without repeating reference edges: ${route}, reversed=${reversed}`, async () => {
    const small = await sharp(Uint8Array.from([
        255, 0, 0, 0, 255, 0,
        0, 0, 255, 0, 0, 0
    ]), { raw: { width: 2, height: 2, channels: 3 } }).png().toBuffer();
    const large = await sharp({ create: { width: 4, height: 3, channels: 3, background: "white" } }).png().toBuffer();
    const files = new Map([["a.png", reversed ? large : small], ["b.png", reversed ? small : large]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, bytes] of files) await writeFuseFile(filesystem, `/${name}`, bytes);
    const input = route === "retained" ? { filesystem:filesystem, cwd: "/" } : files;
    const args = ["-metric", "RMSE", "a.png", "b.png", "diff.png"];
    const result = route === "sync" ? runCompareCliSync(args, files) : await runCompareCli(args, input);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "59825 (0.912871)" });
    const output = route === "retained" ? await readFuseFile(filesystem, "/diff.png") : files.get("diff.png")!;
    expect(await sharp(output).metadata()).toMatchObject({ width: 4, height: 3 });
    const pixels = await sharp(output).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
        const offset = (y * 4 + x) * 4;
        const expected = reversed || x >= 2 || y >= 2 ? [244, 51, 75, 255]
            : [[244, 0, 24, 255], [193, 51, 24, 255], [193, 0, 75, 255], [193, 0, 24, 255]][y * 2 + x];
        expect(Array.from(pixels.subarray(offset, offset + 4)), `${x},${y}`).toEqual(expected);
    }
});

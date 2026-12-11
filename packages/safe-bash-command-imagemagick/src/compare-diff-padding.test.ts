import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCliSync } from "./index.js";

for (const reversed of [false, true])
it(`fills the difference canvas without repeating reference edges: sync, reversed=${reversed}`, async () => {
    const small = await sharp(Uint8Array.from([
        255, 0, 0, 0, 255, 0,
        0, 0, 255, 0, 0, 0
    ]), { raw: { width: 2, height: 2, channels: 3 } }).png().toBuffer();
    const large = await sharp({ create: { width: 4, height: 3, channels: 3, background: "white" } }).png().toBuffer();
    const files = new Map([["a.png", reversed ? large : small], ["b.png", reversed ? small : large]]);

    const args = ["-metric", "RMSE", "a.png", "b.png", "diff.png"];
    const result = runCompareCliSync(args, files);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "59825 (0.912871)" });
    const output = files.get("diff.png")!;
    expect(await sharp(output).metadata()).toMatchObject({ width: 4, height: 3 });
    const pixels = await sharp(output).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
        const offset = (y * 4 + x) * 4;
        const expected = reversed || x >= 2 || y >= 2 ? [244, 51, 75, 255]
            : [[244, 0, 24, 255], [193, 51, 24, 255], [193, 0, 75, 255], [193, 0, 24, 255]][y * 2 + x];
        expect(Array.from(pixels.subarray(offset, offset + 4)), `${x},${y}`).toEqual(expected);
    }
});

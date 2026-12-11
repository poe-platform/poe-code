import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync } from "./index.js";

    it(`applies explicit metric precision without changing comparison results, sync`, async () => {
        const a = await sharp(new Uint8Array([16, 32, 48, 255, 128, 144, 160, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const b = await sharp(new Uint8Array([16, 32, 48, 255, 128, 144, 240, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const files = new Map([["a.png", a], ["b.png", b]]);

        const run = (args: string[]) => runCompareCliSync(args, files);
        const control = await run(["-format", "%[distortion]", "a.png", "b.png", "control.png"]);
        for (const [precision, metric] of [["1", "7e+03 (0.1)"], ["3", "7.27e+03 (0.111)"], ["6", "7269.06 (0.110919)"], ["8", "7269.0577 (0.11091871)"]] as const) {
            expect(await run(["-precision", precision, "-format", "%[distortion]", "a.png", "b.png", "diff.png"]))
                .toEqual({ ...control, stderr: metric });
            const read = (name: string) => files.get(name)!;
            expect(decodeImage(await read("diff.png"))).toEqual(decodeImage(await read("control.png")));
        }
        expect(await run(["-precision", "3", "a.png", "a.png", "null:"])).toEqual({ exitCode: 0, stdout: "", stderr: "0 (0)" });
    });

for (const value of [undefined, "abc", "", "Infinity"]) {
    it(`rejects invalid precision ${String(value)}`, async () => {
        const result = await runCompareCli(value === undefined ? ["-precision"] : ["-precision", value], new Map());
        expect(result.exitCode).toBe(2);
        expect(result.stderr).toContain(value === undefined ? "missing an argument" : "invalid argument");
    });
}

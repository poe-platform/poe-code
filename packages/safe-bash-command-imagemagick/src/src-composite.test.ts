import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runCompositeCliSync, runConvertCliSync } from "./index.js";

const colors = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255], [255, 255, 0, 255]];

for (const command of ["composite", "convert"] as const)

for (const mode of ["Src", "Over"])
for (const offset of [0, 1, -1])
it(`${command} sync ${mode} extends source edges at offset ${offset}`, async () => {
    const overlay = sharp(new Uint8Array(colors.flat()), { raw: { width: 2, height: 2, channels: 4 } }).png().toBufferSync();
    const base = sharp({ create: { width: 3, height: 3, channels: 3, background: "black" } }).png().toBufferSync();
    const files = new Map([["/overlay.png", overlay], ["/base.png", base]]);

    const settings = ["-compose", mode, "-geometry", offset < 0 ? "-1-1" : `+${offset}+${offset}`];
    const args = command === "composite" ? [...settings, "/overlay.png", "/base.png", "/out.png"]
        : ["/base.png", "/overlay.png", ...settings, "-composite", "/out.png"];
    const result = (command === "composite" ? runCompositeCliSync : runConvertCliSync)(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    const actual = decodeImage(files.get("/out.png")!);
    const expected = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
        const sx = x - offset, sy = y - offset;
        expected.push(...(mode === "Src" || (sx >= 0 && sx < 2 && sy >= 0 && sy < 2)
            ? colors[Math.max(0, Math.min(1, sy)) * 2 + Math.max(0, Math.min(1, sx))]!
            : [0, 0, 0, 255]));
    }
    expect([actual.width, actual.height]).toEqual([3, 3]);
    expect([...actual.data]).toEqual(expected);

});

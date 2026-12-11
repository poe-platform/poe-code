import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, PNG32 output decoded as RGBA8.
const cases = [
    { mask: "/small.pgm", expected: "000a14ff1e2832ffc3b9afffa59b91ff877d73ff695f55ff4b4137ff2d2319ff" },
    { mask: "xc:white", expected: "000a14ffe1d7cdffc3b9afffa59b91ff877d73ff695f55ff4b4137ff2d2319ff" },
    { mask: "/white.pgm", expected: "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaffb4bec8ffd2dce6ff" },
    { mask: "/mixed.pgm", expected: "fff5ebff1e2832ff3c4650ffa59b91ff78828cff695f55ff4b4137ffd2dce6ff" },
];

    it.each(cases)(`limits write-mask coverage in sync: $mask`, async ({ mask, expected }) => {
        const files = new Map([
            ["/in.ppm", Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))])],
            ["/small.pgm", Buffer.concat([Buffer.from("P5\n2 1\n255\n"), Buffer.from([255, 255])])],
            ["/white.pgm", Buffer.concat([Buffer.from("P5\n4 2\n255\n"), Buffer.alloc(8, 255)])],
            ["/mixed.pgm", Buffer.concat([Buffer.from("P5\n4 2\n255\n"), Buffer.from([0, 255, 255, 0, 255, 0, 0, 255])])],
            ["/out", Buffer.from("KEEP")],
        ]);

        const args = ["/in.ppm", "-write-mask", mask, "-negate", "+write-mask", "PNG32:/out"];
        {
            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        }
        const output = files.get("/out")!;
        const decoded = decodeImage(output);
        expect([decoded.width, decoded.height]).toEqual([4, 2]);
        expect(Buffer.from(decoded.data).toString("hex")).toBe(expected);
    });

it("leaves uncovered pixel chunks and rows editable", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-size", "4097x2", "xc:red", "-size", "1x1", "-write-mask", "xc:white", "-negate", "+write-mask", "-depth", "8", "rgba:/out"];
    expect(await runConvertCli(args, { filesystem:filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = Buffer.alloc(4097 * 2 * 4, Buffer.from([0, 255, 255, 255]));
    expected.set([255, 0, 0, 255]);
    expect(Buffer.from(await readFuseFile(filesystem, "/out"))).toEqual(expected);
});

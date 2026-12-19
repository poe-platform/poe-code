import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-38 Q16-HDRI grayscale output, exported as RGBA8.
const mean = ["-convolve", "3x1:1,1,1"];
const cases = [
    { name: "no-op", samples: [0, 1, 3], operations: [], expected: [0, 1, 3] },
    { name: "single mean", samples: [0, 1, 3], operations: mean, expected: [0, 1, 2] },
    { name: "two means retain fractions", samples: [0, 1, 3], operations: [...mean, ...mean], expected: [1, 1, 2] },
    { name: "sharpen then add retains signed samples", samples: [0, 255, 0], operations: ["-convolve", "3x1:-1,3,-1", "-evaluate", "add", "20%"], expected: [0, 255, 0] },
];

for (const retained of [false, true]) {
    it.each(cases)(`preserves 8-bit convolution intermediates: $name (retained=${retained})`, async ({ samples, operations, expected }) => {
        const input = Buffer.concat([
            Buffer.from("P7\nWIDTH 3\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nTUPLTYPE GRAYSCALE\nENDHDR\n"),
            Buffer.from(samples),
        ]);
        const files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const args = ["/in.pam", "-virtual-pixel", "mirror", ...operations, "-depth", "8", "rgba:/out.raw"];
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect([...output]).toEqual(expected.flatMap(value => [value, value, value, 255]));
    });
}

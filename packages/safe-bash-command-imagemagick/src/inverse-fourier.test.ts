import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI without FFTW: validate the pair before the delegate.

    for (const operator of ["-ift", "+ift"]) {
        it.each([
            { name: "single input", inputs: ["a.ppm"], output: ["out.miff"], pair: false },
            { name: "single input to stdout", inputs: ["a.ppm"], output: ["-depth", "8", "rgb:-"], pair: false },
            { name: "pair to file", inputs: ["a.ppm", "b.ppm"], output: ["out.miff"], pair: true },
            { name: "pair to info", inputs: ["a.ppm", "b.ppm"], output: ["-format", "%wx%h:%p/%n %[fx:r];", "info:"], pair: true },
            { name: "pair to stdout", inputs: ["a.ppm", "b.ppm"], output: ["-depth", "8", "rgb:-"], pair: true },
            { name: "pair reduced by delete", inputs: ["a.ppm", "b.ppm", "+delete"], output: ["out.miff"], pair: false },
            { name: "single input in group", inputs: ["a.ppm", "(", "b.ppm"], output: [")", "out.miff"], pair: false },
        ])(`sync: ${operator} $name`, async ({ inputs, output, pair }) => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([
                ["a.ppm", new TextEncoder().encode("P3\n2 1\n255\n66 23 41  19 110 221\n")],
                ["b.ppm", new TextEncoder().encode("P3\n1 2\n255\n17 67 93  208 112 49\n")],
                ["out.miff", original]
            ]);

            const argv = [...inputs, operator, ...output];

            const result = runMagickCliSync(argv, files);
            expect.soft(result.exitCode).toBe(1);
            expect.soft(result.stdout).toBe("");
            if (pair) {
                expect.soft(result.stderr).toContain("delegate library support not built-in `a.ppm' (FFTW)");
                expect.soft(result.stderr).toContain("no images");
            } else {
                expect.soft(result.stderr).toContain(`image sequence is required '${operator}'`);
                expect.soft(result.stderr).not.toContain("FFTW");
            }
            const destination = files.get("out.miff");
            expect.soft(destination).toEqual(original);
        });
    }

it("keeps both input images readable without inverse Fourier", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/a.ppm", new TextEncoder().encode("P3\n2 1\n255\n66 23 41  19 110 221\n"));
    await writeFuseFile(fs, "/b.ppm", new TextEncoder().encode("P3\n1 2\n255\n17 67 93  208 112 49\n"));
    expect(await runMagickCli(["a.ppm", "b.ppm", "-format", "%z:%[fx:r];", "info:"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: "8:0.258824;8:0.0666667;", stderr: "" });
});

    for (const operator of ["-ift", "+ift"]) {
        it.each([
            { inputs: [], expected: "" },
            { inputs: ["xc:blue"], expected: "0000ff" },
            { inputs: ["xc:blue", "xc:white"], expected: "0000ffffffff" },
        ])(`sync: ${operator} preserves trailing images $inputs`, async ({ inputs, expected }) => {
            const argv = ["xc:red", "xc:lime", ...inputs, operator, "+append", "-depth", "8", "rgb:-"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect.soft(result.exitCode).toBe(inputs.length ? 0 : 1);
            expect.soft(Buffer.from(result.stdoutBytes ?? []).toString("hex")).toBe(expected);
            expect.soft(result.stderr).toContain("delegate library support not built-in `red' (FFTW)");
            if (inputs.length) expect.soft(result.stderr).not.toContain("no images");
            else expect.soft(result.stderr).toContain("no images found for operation '+append'");
        });
    }

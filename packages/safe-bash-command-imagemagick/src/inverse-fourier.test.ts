import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

for (const operator of ["-ift", "+ift"]) {
    it.each([
        { inputs: [], output: ["out.miff"], error: "no images found for operation" },
        { inputs: ["a.ppm"], output: ["out.miff"], error: "image sequence is required" },
        { inputs: ["a.ppm"], output: ["-depth", "8", "rgb:-"], error: "image sequence is required" },
        { inputs: ["a.ppm", "b.ppm", "+delete"], output: ["out.miff"], error: "image sequence is required" },
        { inputs: ["a.ppm", "(", "b.ppm"], output: [")", "out.miff"], error: "image sequence is required" },
    ])(`${operator} validates $inputs before replacing output`, ({ inputs, output, error }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([
            ["a.ppm", new TextEncoder().encode("P3\n2 1\n255\n66 23 41 19 110 221\n")],
            ["b.ppm", new TextEncoder().encode("P3\n1 2\n255\n17 67 93 208 112 49\n")],
            ["out.miff", original]
        ]);
        const result = runMagickCliSync([...inputs, operator, ...output], files);
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(`${error} '${operator}'`);
        expect(result.stderr).not.toContain("FFTW");
        expect(files.get("out.miff")).toEqual(original);
    });

    it(`${operator} replaces only the first pair and preserves trailing images`, () => {
        const result = runMagickCliSync(["xc:black", "xc:black", "xc:blue", "xc:white", operator, "+append", "-depth", "8", "rgb:-"], new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("0000000000ffffffff");
    });

    it(`${operator} retains pair validation through MemoryFuse`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
            await writeFuseFile(fs, "/out.miff", new TextEncoder().encode("KEEP"));
            const result = await runMagickCli(["xc:red", operator, "/out.miff"], { filesystem: fs, cwd: "/" });
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`image sequence is required '${operator}'`);
            expect(new TextDecoder().decode(await readFuseFile(fs, "/out.miff"))).toBe("KEEP");
        } finally { fs.destroy(); }
    });
}

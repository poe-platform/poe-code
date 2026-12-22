import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixture from "./fixtures/inverse-fourier.json" with { type: "json" };

for (const retained of [false, true]) it.each(fixture.cases)(`reconstructs $name (retained=${retained})`, async test => {
    const files = new Map(Object.entries(test.files).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
    const fs = retained ? createMemoryFuseFileSystem() : undefined;
    try {
        if (fs) for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = fs ? await runMagickCli(test.args, { filesystem: fs, cwd: "/" }) : await runConvertCli(test.args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const raw = fs ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        const expected = Buffer.from(test.outputs["/out.raw"], "hex");
        expect(raw.length).toBe(expected.length);
        const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        for (let i = 0; i < raw.length / 4; i++) {
            expect(Math.abs(view.getFloat32(i * 4) - expected.readFloatBE(i * 4))).toBeLessThan(1e-8);
            expect(Math.abs(view.getFloat32(i * 4) - (i === test.size[0]! + 1 ? test.amplitude : 0))).toBeLessThan(1e-8);
        }
        const meta = fs ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(meta).toString("hex")).toBe(test.outputs["/out.meta"]);
    } finally { fs?.destroy(); }
});

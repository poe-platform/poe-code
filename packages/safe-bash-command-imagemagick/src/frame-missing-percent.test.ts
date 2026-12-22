import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-35 and 7.1.2-37 Q16-HDRI outputs.
const references = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/frame-missing-percent.json.gz", import.meta.url))).toString()) as {
    cases: { name: string; args: string[]; files: Record<string, string>; expected: Record<string, string> }[];
};

for (const retained of [false, true]) {
    it.each(references.cases)(`reuses the resolved percentage thickness: $name (retained=${retained})`, async reference => {
        const files = new Map(Object.entries(reference.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
        const filesystem = createMemoryFuseFileSystem();
        try {
            if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = await runMagickCli(reference.args, retained ? { filesystem, cwd: "/" } : files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            for (const [path, hex] of Object.entries(reference.expected)) {
                const actual = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
                expect(Buffer.from(actual).toString("hex"), path).toBe(hex);
            }
        } finally {
            filesystem.destroy();
        }
    });

    it.each([
        ["20%", "21 16 21x16+0+0"], ["20%x20%", "21 16 21x16+0+0"],
        ["20x0%", "21 12 21x12+0+0"], ["0x20%", "15 16 15x16+0+0"],
        ["2x", "19 12 19x12+0+0"], ["x2", "15 16 15x16+0+0"],
    ])(`preserves explicit -frame axes for %s (retained=${retained})`, async (geometry, expected) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        try {
            const result = await runMagickCli(["-size", "15x12", "xc:red", "-frame", geometry,
                "-format", "%w %h %g", "info:/out.meta"], retained ? { filesystem, cwd: "/" } : files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const actual = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(new TextDecoder().decode(actual)).toBe(expected);
        } finally {
            filesystem.destroy();
        }
    });

    it(`checks the copied thickness against geometry limits (retained=${retained})`, async () => {
        const original = new TextEncoder().encode("unchanged");
        const files = new Map([["/out.rgba", original]]);
        const filesystem = createMemoryFuseFileSystem();
        try {
            await writeFuseFile(filesystem, "/out.rgba", original);
            const result = await runMagickCli(["-limit", "height", "17", "-size", "15x12", "xc:red",
                "-frame", "20%x", "rgba:/out.rgba"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("height resource limit exceeded");
            const actual = retained ? await readFuseFile(filesystem, "/out.rgba") : files.get("/out.rgba");
            expect(actual).toEqual(original);
        } finally {
            filesystem.destroy();
        }
    });

}

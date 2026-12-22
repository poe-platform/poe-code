import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import fixtures from "./fixtures/crop-fractional-gravity.json" with { type: "json" };
import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35/-37 Q16-HDRI RGBA16 pixels and page metadata.
for (const mode of ["map", "retained"] as const) {
    it.each(fixtures.cases)(`matches fractional crop $name (${mode})`, async ({ input, args, rgba, meta }) => {
        const bytes = Buffer.from(fixtures.inputs[input as keyof typeof fixtures.inputs], "hex");
        if (mode === "map") {
            const files = new Map<string, Uint8Array>([["/input.pam", bytes]]);
            expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
            expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(rgba);
            expect(Buffer.from(files.get("/out.meta")!).toString()).toBe(meta);
        } else {
            const filesystem = createMemoryFuseFileSystem();
            try {
                await writeFuseFile(filesystem, "/input.pam", bytes);
                expect(await runMagickCli(args, { filesystem, cwd: "/", env: {} }))
                    .toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
                expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(rgba);
                expect(Buffer.from(await readFuseFile(filesystem, "/out.meta")).toString()).toBe(meta);
            } finally {
                filesystem.destroy();
            }
        }
    });
}

// Integer controls and bang viewports share the same selected raster pixels.
it.each([
    ["Center", "4x3+1+1", "4 3 5x4+1+1", [6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19]],
    ["Center", "4x3-1-1", "4 3 5x4+0+0", [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13]],
    ["SouthEast", "4x3+1+1", "4 3 5x4+0+0", [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13]],
    ["SouthEast", "4x3-1-1", "3 2 5x4+2+2", [12, 13, 14, 17, 18, 19]],
    ["Center", "4x3+1.5+1.5!", "4 3 4x3+0+0", [6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19]],
    ["Center", "4x3-1.5-1.5!", "4 3 4x3+0+0", [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13]],
    ["SouthEast", "4x3-0.5+0.5!", "4 3 4x3+0+0", [6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19]],
    ["NorthWest", "4x3-1.5-1.5!", "3 2 4x3+1+1", [0, 1, 2, 5, 6, 7]],
] as const)("retains pixels and page for %s crop %s", (gravity, geometry, meta, ids) => {
    const input = Buffer.from(fixtures.inputs["5x4"], "hex");
    const pixels = input.subarray(input.indexOf("ENDHDR\n") + "ENDHDR\n".length);
    const files = new Map<string, Uint8Array>([["/input.pam", input]]);
    const result = runMagickCliSync(["/input.pam", "-gravity", gravity, "-crop", geometry,
        "-depth", "16", "-endian", "MSB", "-write", "RGBA:/out.raw", "-format", "%w %h %g", "info:"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: meta });
    expect(Buffer.from(files.get("/out.raw")!)).toEqual(Buffer.concat(ids.map(id => pixels.subarray(id * 8, id * 8 + 8))));
});

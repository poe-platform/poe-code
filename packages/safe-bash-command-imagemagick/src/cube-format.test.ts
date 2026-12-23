import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: CUBE expands to a 512x512 Hald image.
const identity = new TextEncoder().encode('TITLE "sample"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
const invert = new TextEncoder().encode('TITLE "invert"\nLUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n');

for (const retained of [false, true]) {
    it(`preserves CUBE metadata and distinguishes actual MIFF input (retained=${retained})`, async () => {
        const miff = new TextEncoder().encode("id=ImageMagick class=DirectClass colorspace=sRGB matte=False columns=1 rows=1 depth=8\n:\x1a\x00\x00\x00");
        const files = new Map([["/identity.cube", identity], ["/actual.miff", miff]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        for (const [input, expected] of [["CUBE:/identity.cube", "CUBE:512x512"], ["/actual.miff", "MIFF:1x1"]] as const) {
            const result = await runMagickCli([input, "-format", "%m:%wx%h", "info:/out.meta"], retained ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
            expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta"))).toBe(expected);
        }
        expect(retained ? await readFuseFile(filesystem, "/identity.cube") : files.get("/identity.cube")).toEqual(identity);
    });

    for (const [name, table, expected] of [["identity", identity, "ff00004080c00000ff"], ["invert", invert, "00ffffbf7f3fffff00"]] as const) {
        it(`preserves ${name} CUBE lookup pixels (retained=${retained})`, async () => {
            const pixels = Buffer.from("ff00004080c00000ff", "hex");
            const files = new Map<string, Uint8Array>([["/in.rgb", pixels], ["/lut.cube", table]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = await runMagickCli(["-size", "3x1", "-depth", "8", "RGB:/in.rgb", "CUBE:/lut.cube", "-hald-clut", "RGB:/out.rgb"], retained ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.rgb") : files.get("/out.rgb")!).toString("hex")).toBe(expected);
        });
    }

    for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        it(`preserves output when CUBE exceeds ${limits[1]} limits (retained=${retained})`, async () => {
            const original = Uint8Array.of(42);
            const files = new Map([["/identity.cube", identity], ["/out.meta", original]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = await runMagickCli([...limits, "CUBE:/identity.cube", "-format", "%m:%wx%h", "info:/out.meta"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("resource limit exceeded");
            expect(retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")).toEqual(original);
        });
    }
}

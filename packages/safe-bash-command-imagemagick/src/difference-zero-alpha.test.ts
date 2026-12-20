import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { compositePixelsSteps } from "./composite-pixels.js";
import fixture from "./fixtures/difference-zero-alpha.json" with { type: "json" };
import { runConvertCli, runMagickCli } from "./index.js";

for (const ArrayType of [Uint8Array, Float64Array]) {
    it(`${ArrayType.name}: Difference clears hidden RGB when both pixels are transparent`, () => {
        const destination = { width: 1, height: 1, hasAlpha: true, data: new ArrayType([129, 128, 255, 0]) };
        const source = { width: 1, height: 1, hasAlpha: true, data: new ArrayType([55, 251, 72, 0]) };
        const output = new ArrayType(4);
        for (const ignored of compositePixelsSteps(destination, source, output, "Difference", 0, 0)) { /* drain */ }
        expect([...output]).toEqual([0, 0, 0, 0]);
    });
}

// First twelve pixels from recorded ImageMagick 7.1.2-35 Q16-HDRI output,
// including transparent, partially transparent, and opaque input pixels.
for (const retained of [false, true])
for (const [compose, expected] of Object.entries(fixture.expected)) {
    it(`${retained ? "retained" : "Map"}: ${compose} matches exact native RGBA16 bytes`, async () => {
        const files = new Map<string, Uint8Array>([
            ["/in.png", Buffer.from(fixture.destination, "hex")],
            ["/overlay.pam", Buffer.from(fixture.source, "hex")],
        ]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (retained) for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const args = ["/in.png", "/overlay.pam", "-compose", compose, "-composite", "-depth", "16", "-endian", "MSB",
            "-write", "RGBA:/out.raw", "-format", "%wx%h%O;", "info:/out.meta"];
        expect(retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        const metadata = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
        expect(Buffer.from(metadata).toString()).toBe("12x1+0+0;");
    });
}

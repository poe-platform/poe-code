import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli } from "./index.js";
import profiles from "./icc-conversion-fixtures.json" with { type: "json" };

const source = readFileSync(new URL("./fixtures/strip-gamma.png", import.meta.url));
const profile = new Uint8Array(Buffer.from(profiles["a98.icc"], "base64"));

function chunks(bytes: Uint8Array): string[] {
    const names: string[] = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset < bytes.length; offset += view.getUint32(offset) + 12) {
        names.push(new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)));
    }
    return names;
}

// ImageMagick 7.1.2-35: strip's exclusion artifact survives profile attachment;
// ICC output also requires an enabled text chunk; changing the exclusion define does not clear the artifact.
for (const retained of [false, true]) {
    it.each([
        { name: "strip", options: ["-strip"], present: false },
        { name: "strip with numbered final output", options: ["-strip"], present: false, output: "/final-%d.png" },
        { name: "profile removal", options: ["+profile", "icc"], present: true },
        { name: "unrelated exclusion", options: ["-strip", "-define", "png:exclude-chunk=gAMA"], present: false },
        { name: "cleared exclusion define", options: ["-strip", "-define", "png:exclude-chunk="], present: false },
        { name: "removed exclusion define", options: ["-define", "png:exclude-chunk=gAMA", "-strip", "+define", "png:exclude-chunk"], present: false },
        { name: "ICC inclusion without text", options: ["-strip", "-define", "png:include-chunk=iCCP"], present: false },
        { name: "explicit ICC and text inclusion", options: ["-strip", "-define", "png:include-chunk= iCcP , tEXt "], present: true },
        { name: "inclusion before strip", options: ["-define", "png:include-chunk=iCCP,tEXt", "-strip"], present: true },
        { name: "include all", options: ["-strip", "-define", "png:include-chunk=all"], present: true },
        { name: "include over exclude all", options: ["-strip", "-define", "png:exclude-chunk=all", "-define", "png:include-chunk=iCCP,zTXt"], present: true },
        { name: "include none", options: ["-strip", "-define", "png:include-chunk=none"], present: false },
    ])(`keeps PNG ICC output policy after $name, retained=${retained}`, async ({ options, present, output = "/final.png" }) => {
        const files = new Map<string, Uint8Array>([["/input.png", source], ["/a98.icc", profile]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli(["/input.png", "-profile", "/a98.icc", ...options,
            "-profile", "/a98.icc", "-write", "/single.png", "-write", "/frame-%d.png", output],
        retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/single.png", "/frame-0.png", output.replace("%d", "0")]) {
            const bytes = retained ? await readFuseFile(fs, path) : files.get(path)!;
            expect(chunks(bytes).includes("iCCP"), path).toBe(present);
            const image = decodeImage(bytes);
            expect(image.icc, path).toEqual(present ? profile : undefined);
            expect(image.data, path).toEqual(decodeImage(source).data);
        }
    });

    it(`preserves the reattached ICC for JPEG, TIFF and later conversion, retained=${retained}`, async () => {
        const files = new Map<string, Uint8Array>([["/input.png", source], ["/a98.icc", profile],
            ["/srgb.icc", new Uint8Array(Buffer.from(profiles["srgb.icc"], "base64"))]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli(["/input.png", "-profile", "/a98.icc", "-write", "/before.png",
            "-strip", "-profile", "/a98.icc", "-write", "/after.png", "-write", "/out.jpg", "-write", "/out.tiff",
            "-profile", "/srgb.icc", "/converted.tiff"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/before.png", "/out.jpg", "/out.tiff"]) {
            const bytes = retained ? await readFuseFile(fs, path) : files.get(path)!;
            expect(decodeImage(bytes).icc, path).toEqual(profile);
        }
        const after = retained ? await readFuseFile(fs, "/after.png") : files.get("/after.png")!;
        expect(chunks(after)).not.toContain("iCCP");
        const converted = decodeImage(retained ? await readFuseFile(fs, "/converted.tiff") : files.get("/converted.tiff")!);
        const control = new Map(files);
        expect((await runConvertCli(["/input.png", "-profile", "/a98.icc", "-profile", "/srgb.icc", "/control.tiff"], control)).exitCode).toBe(0);
        expect(converted.icc).toEqual(files.get("/srgb.icc"));
        expect(converted.data).toEqual(decodeImage(control.get("/control.tiff")!).data);
    });
}

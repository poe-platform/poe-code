import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runMagickCli, runMagickCliSync } from "./index.js";

const native = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/miff/exif-xmp.miff", import.meta.url)));

for (const mode of ["buffered", "retained", "sync"] as const) {
    it(`identifies and converts native MIFF profiles (${mode})`, async () => {
        const files = new Map([["/input.miff", native]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.miff", native);
        const identify = ["identify", "-format", "%m|%wx%h|%[profiles]|%[pixel:p{0,0}]", "/input.miff"];
        const result = mode === "sync" ? runMagickCliSync(identify, files)
            : await runMagickCli(identify, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stdout: "MIFF|1x1|exif,xmp|srgba(0,0,0,0)" });
        const convert = ["/input.miff", "/out.png"];
        const converted = mode === "sync" ? runMagickCliSync(convert, files)
            : await runMagickCli(convert, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(converted.exitCode).toBe(0);
        const output = mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        expect(decodeImage(output).data).toEqual(new Uint8Array(4));
        const metadata = readImageMetadata(output);
        expect(metadata.xmp).toEqual(readImageMetadata(native).xmp);
        expect(metadata.exif).toBeDefined();
    });

    it(`preserves destination when a MIFF profile is truncated (${mode})`, async () => {
        const malformed = native.slice(0, native.indexOf(26) + 10);
        const sentinel = new TextEncoder().encode("existing destination");
        const files = new Map([["/input.miff", malformed], ["/out.png", sentinel]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.miff", malformed);
        await writeFuseFile(fs, "/out.png", sentinel);
        const args = ["/input.miff", "/out.png"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("Truncated MIFF profile");
        expect(mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(sentinel);
    });
}

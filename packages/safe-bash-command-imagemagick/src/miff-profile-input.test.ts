import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

const native = new Uint8Array(readFileSync(new URL("./fixtures/image-ast/miff/exif-xmp.miff", import.meta.url)));

    it(`identifies and converts native MIFF profiles (sync)`, async () => {
        const files = new Map([["/input.miff", native]]);

        const identify = ["identify", "-format", "%m|%wx%h|%[profiles]|%[pixel:p{0,0}]", "/input.miff"];
        const result = runMagickCliSync(identify, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "MIFF|1x1|exif,xmp|srgba(0,0,0,0)" });
        const convert = ["/input.miff", "/out.png"];
        const converted = runMagickCliSync(convert, files);
        expect(converted.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect(decodeImage(output).data).toEqual(new Uint8Array(4));
        const metadata = readImageMetadata(output);
        expect(metadata.xmp).toEqual(readImageMetadata(native).xmp);
        expect(metadata.exif).toBeDefined();
    });

    it(`preserves destination when a MIFF profile is truncated (sync)`, async () => {
        const malformed = native.slice(0, native.indexOf(26) + 10);
        const sentinel = new TextEncoder().encode("existing destination");
        const files = new Map([["/input.miff", malformed], ["/out.png", sentinel]]);

        const args = ["/input.miff", "/out.png"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("Truncated MIFF profile");
        expect(files.get("/out.png")).toEqual(sentinel);
    });

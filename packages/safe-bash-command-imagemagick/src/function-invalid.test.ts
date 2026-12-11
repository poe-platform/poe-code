import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([false, true])(`sync: rejects unknown functions without changing output (existing=%s)`, async existing => {
        const input = await sharp(new Uint8Array([255, 255, 255, 255]), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        const files = new Map([["in.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        if (existing) {
            files.set("out.png", input);
            await writeFuseFile(filesystem, "/out.png", input);
        }
        const args = ["in.png", "-function", "Bogus", "1", "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("unrecognized function '-function' 'Bogus'");
        if (existing) {
            expect(files.get("out.png")).toEqual(input);
        } else {
            expect(files.has("out.png")).toBe(false);
            expect(await readFuseDirectory(filesystem, "/")).toHaveLength(1);
        }
    });

    it.each(["bogus", "0.5junk", "0.5,bogus"])(`sync: rejects malformed coefficients %s without replacing output`, async parameters => {
        const input = await sharp(new Uint8Array([25, 100, 220]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
        const destination = await sharp(new Uint8Array([255, 0, 0]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
        const files = new Map([["in.png", input], ["out.png", destination]]);

        const args = ["in.png", "-function", "Polynomial", parameters, "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("-function");
        expect(files.get("out.png")).toEqual(destination);
    });

    it.each([
        ["Polynomial", "0,0.25", 64],
        ["Sinusoid", "1,90,0.5,0.5", 255],
        ["ArcSin", "1,0.5,1,0.5", 0],
        ["ArcTan", "1,0,1,0.5", 128],
        ["pOlYnOmIaL", "0,0.25", 64],
    ] as const)(`sync: preserves supported function %s`, async (name, parameters, expected) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:black", "-function", name, parameters, "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual([expected, expected, expected, 255]);
    });

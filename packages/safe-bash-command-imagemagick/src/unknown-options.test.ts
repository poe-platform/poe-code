import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

for (const retained of [false, true]) {
    for (const option of ["-unknown-thing", "+unknown-thing"]) {
        it.each([false, true])(`rejects ${option}, retained=${retained}, existing output=%s`, async existing => {
            const bytes = await sharp(Uint8Array.of(100, 150, 200, 255), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
            const files = new Map([["input.png", bytes]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/input.png", bytes);
            if (existing) {
                files.set("out.png", bytes);
                await writeFuseFile(filesystem, "/out.png", bytes);
            }
            const result = await runConvertCli(["input.png", option, "value", "out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(11);
            expect(result.stderr).toContain(`unrecognized option '${option}'`);
            expect(result.stdout).toBe("");
            expect(result.stdoutBytes).toBeUndefined();
            if (retained) {
                expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(existing ? ["input.png", "out.png"] : ["input.png"]);
                if (existing) expect(await readFuseFile(filesystem, "/out.png")).toEqual(bytes);
            } else {
                expect(files.get("out.png")).toEqual(existing ? bytes : undefined);
            }
        });
    }
    it(`accepts literal option-like filenames after --, retained=${retained}`, async () => {
        const bytes = await sharp(Uint8Array.of(100, 150, 200, 255), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        const files = new Map([["-unknown-thing", bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/-unknown-thing", bytes);
        const result = await runConvertCli(["--", "-unknown-thing", "out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
    });
}

    for (const output of ["rgb:out", "info:out"]) {
        it.each(["-minify", "-not-a-real-option", "-magnify"])(`matches native conversion status and output for %s (sync, ${output})`, async option => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out", original]]);

            const args = ["xc:red", option, "-depth", "8", ...(output === "info:out" ? ["-format", "%w,%h"] : []), output];

            const result = runConvertCliSync(args, files);
            const success = option === "-magnify";
            expect(result.exitCode).toBe(success ? 0 : 11);
            expect(result.stdout).toBe("");
            if (success) expect(result.stderr).toBe("");
            else expect(result.stderr).toContain(`unrecognized option '${option}'`);
            const expected = success ? output === "rgb:out" ? Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0) : new TextEncoder().encode("2,2") : original;
            expect(files.get("out")).toEqual(expected);
        });
    }

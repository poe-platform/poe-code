import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, symlinkFusePath, readFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "retained-symlink", "sync"] as const) {
    it.each(["option", "missing", "corrupt", "trailing-option", "trailing-argument"] as const)(`retains completed mogrify edits before a later %s failure (${mode})`, async failure => {
        const pixels = [255, 0, 0, 0, 255, 0];
        const original = await sharp(Uint8Array.from(pixels), { raw: { width: 2, height: 1, channels: 3 } }).png().toBuffer();
        const files = new Map([["/a.png", original], ["/b.png", original], ["/corrupt.png", new Uint8Array([1, 2, 3])]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const symlink = mode === "retained-symlink";
        if (symlink) await symlinkFusePath(filesystem, "/a.png", "/link.png");
        const target = symlink ? "/link.png" : "/a.png";
        const failingArg = failure === "trailing-argument" ? "-resize" : failure.endsWith("option") ? "-no-such-option" : `/${failure}.png`;
        const argv = ["mogrify", "-negate", target, failingArg, ...(failure.startsWith("trailing-") ? [] : ["/b.png"])];
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode.startsWith("retained") ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(failure === "corrupt" ? "unsupported image format" : failingArg);
        const edited = mode.startsWith("retained") ? await readFuseFile(filesystem, target) : files.get(target)!;
        expect(Array.from(decodeImage(edited).data).filter((_, index) => index % 4 !== 3)).toEqual(pixels.map(value => 255 - value));
        const later = mode.startsWith("retained") ? await readFuseFile(filesystem, "/b.png") : files.get("/b.png")!;
        if (failure === "corrupt") expect(Array.from(decodeImage(later).data).filter((_, index) => index % 4 !== 3)).toEqual(pixels.map(value => 255 - value));
        else expect(later).toEqual(original);
        if (symlink) {
            expect(await readFuseFile(filesystem, "/a.png")).toEqual(original);
            expect((await statFusePath(filesystem, target, { followFinal: false })).type).toBe("file");
        }
        expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a.png", "b.png", "corrupt.png", ...(symlink ? ["link.png"] : [])].sort());
    });
}

    it.each([
        [ ["-resize"], "missing argument" ],
        [ ["-format"], "missing argument" ],
        [ ["-path"], "missing argument" ],
        [ ["-density"], "missing argument" ],
        [ ["-annotate", "+0+0"], "missing argument" ],
        [ ["-set", "comment"], "missing argument" ],
        [ ["-morphology", "Dilate"], "missing argument" ],
        [ ["-no-such-option"], "unrecognized option" ],
        [ ["-negate"], "" ],
        [ ["-resize", "50%"], "" ],
    ] as const)(`validates target-free mogrify options %j (sync)`, async (args, error) => {
        const argv = ["mogrify", ...args];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(error ? 1 : 0);
        expect(result.stderr).toContain(error);
    });

// ImageMagick 7.1.2-35 Q16-HDRI: an absent input stops in-place edits,
// while -path output continues past the failure and retains a nonzero status.
for (const mode of ["sync", "retained"] as const) {
    for (const options of [["-negate"], ["-flop"], ["-format", "ppm", "-negate"]]) {
        for (const missingFirst of [false, true]) {
            it.each([false, true])(`handles a ${missingFirst ? "first" : "middle"} missing mogrify input with ${options.join(" ")} (${mode}, -path: %s)`, async separateOutput => {
                const a = Buffer.from("50360a3220310a3235350a144664ff0046", "hex");
                const b = Buffer.from("50360a3220310a3235350a324664ff0046", "hex");
                const files = new Map<string, Uint8Array>([["/a.ppm", a], ["/b.ppm", b]]);
                const filesystem = createMemoryFuseFileSystem();
                onTestFinished(() => filesystem.destroy());
                for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
                await mkdirFusePath(filesystem, "/dest");
                const targets = missingFirst ? ["/missing.ppm", "/a.ppm", "/b.ppm"] : ["/a.ppm", "/missing.ppm", "/b.ppm"];
                const argv = ["mogrify", ...(separateOutput ? ["-path", "/dest"] : []), ...options, ...targets];
                const result = mode === "sync" ? runMagickCliSync(argv, files)
                    : await runMagickCli(argv, { filesystem, cwd: "/" });
                expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "mogrify: unable to open image '/missing.ppm': No such file or directory\n" });
                const editedA = Buffer.from(options[0] === "-flop" ? "50360a3220310a3235350aff0046144664" : "50360a3220310a3235350aebb99b00ffb9", "hex");
                const editedB = Buffer.from(options[0] === "-flop" ? "50360a3220310a3235350aff0046324664" : "50360a3220310a3235350acdb99b00ffb9", "hex");
                const expected = new Map([["/a.ppm", separateOutput || missingFirst ? a : editedA], ["/b.ppm", b]]);
                if (separateOutput) {
                    expected.set("/dest/a.ppm", editedA);
                    expected.set("/dest/b.ppm", editedB);
                }
                for (const [path, bytes] of expected) {
                    const actual = mode === "sync" ? files.get(path)! : await readFuseFile(filesystem, path);
                    expect(Array.from(actual), path).toEqual(Array.from(bytes));
                }
                if (mode === "sync") expect([...files.keys()].sort()).toEqual([...expected.keys()].sort());
                else expect((await readFuseDirectory(filesystem, "/dest")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(separateOutput ? ["a.ppm", "b.ppm"] : []);
            });
        }
    }
}

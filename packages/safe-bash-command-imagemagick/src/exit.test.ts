import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "buffered", "retained"] as const) {
    it(`preserves earlier mogrify edits before rejecting -exit (${mode})`, async () => {
        const original = Buffer.from("50360a3120310a3235350aff0000", "hex");
        const files = new Map([["/first.ppm", original], ["/later.ppm", original]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = ["mogrify", "-negate", "/first.ppm", "-exit", "/later.ppm"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "mogrify: unrecognized option '-exit'\n" });
        const first = mode === "retained" ? await readFuseFile(filesystem, "/first.ppm") : files.get("/first.ppm")!;
        const later = mode === "retained" ? await readFuseFile(filesystem, "/later.ppm") : files.get("/later.ppm")!;
        expect(Buffer.from(first).toString("hex")).toBe("50360a3120310a3235350a00ffff");
        expect(Buffer.from(later)).toEqual(original);
    });

    it.each(["-exit", "+exit"])(`rejects a lone top-level %s without file effects (${mode})`, async option => {
        const sentinel = new TextEncoder().encode("keep");
        const files = new Map([["sentinel", sentinel]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/sentinel", sentinel);

        const result = mode === "sync" ? runMagickCliSync([option], files)
            : await runMagickCli([option], mode === "retained" ? { filesystem, cwd: "/" } : files);

        // Recorded ImageMagick 7.1.2-35 status and diagnostic, without its C source location.
        expect(result).toEqual({
            exitCode: 1,
            stdout: expect.stringContaining("Usage: magick "),
            stderr: `magick: invalid argument for option '${option}'\n`
        });
        expect(result.stdout.startsWith("Version: ImageMagick ")).toBe(true);
        expect(files).toEqual(new Map([["sentinel", sentinel]]));
        expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["sentinel"]);
        expect(await readFuseFile(filesystem, "/sentinel")).toEqual(sentinel);
    });

    it.each([
        [["xc:red", "-write", "saved.ppm", "-exit", "xc:blue", "later.ppm"], ["saved.ppm"], ""],
        [["xc:red", "-write", "saved.ppm", "-exit"], ["saved.ppm"], ""],
        [["xc:red", "-exit"], [], ""],
        [["-exit", "/missing.ppm"], [], ""],
        [["-quiet", "-exit"], [], ""],
        [["(", "-exit", ")"], [], ""],
        [["xc:red", "-print", "before", "-exit", "-print", "after", "later.ppm"], [], "6265666f7265"],
        [["xc:red", "-depth", "8", "-write", "rgb:-", "-exit", "xc:blue", "rgb:-"], [], "ff0000"],
        [["xc:red", "-write", "saved.ppm", "null:"], ["saved.ppm"], ""],
        [["xc:red", "-exit", "-not-an-option", "later.ppm"], [], ""],
        [["(", "xc:red", "-write", "saved.ppm", "-exit", ")", "later.ppm"], ["saved.ppm"], ""],
        [["xc:red", "-set", "comment", "-exit", "-depth", "8", "rgb:-"], [], "ff0000"],
        [["xc:red", "--", "-exit"], [], "", "magick: missing argument '--' at CLI arg 2\n"],
    ] as const)(`stops only at an exit option (${mode}): %j`, async (args, names, hex, error: string = "") => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());

        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(error ? 11 : 0);
        expect(result.stderr).toBe(error);
        const stdout = result.stdoutBytes ?? new TextEncoder().encode(result.stdout);
        expect(Buffer.from(stdout).toString("hex")).toBe(hex);
        const actualNames = mode === "retained"
            ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name))
            : [...files.keys()];
        expect(actualNames).toEqual(names);
        if (names.some(name => name === "saved.ppm")) {
            const saved = mode === "retained" ? await readFuseFile(filesystem, "/saved.ppm") : files.get("saved.ppm")!;
            expect(Buffer.from(saved).subarray(-6).toString("hex")).toBe("ffff00000000");
        }
    });
}

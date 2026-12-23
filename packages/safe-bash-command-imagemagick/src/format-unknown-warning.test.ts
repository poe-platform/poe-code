import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 keeps conversion warning failure enabled after its + form.
for (const mode of ["sync", "map", "retained"]) {
    it.each([
        { options: [], exitCode: 0, quiet: false },
        { options: ["+regard-warnings"], exitCode: 0, quiet: false },
        { options: ["-regard-warnings"], exitCode: 1, quiet: false },
        { options: ["-regard-warnings", "-quiet"], exitCode: 1, quiet: true },
        { options: ["-regard-warnings", "+regard-warnings"], exitCode: 1, quiet: false },
        { options: ["-regard-warnings", "+regard-warnings", "-quiet"], exitCode: 1, quiet: true }
    ])(`${mode}: unknown format property $options`, async ({ options, exitCode, quiet }) => {
        const args = [...options, "xc:red", "-format", "A%[unknown-property]B", "info:/out.meta"];
        const files = new Map<string, Uint8Array>();
        const filesystem = mode === "retained" ? createMemoryFuseFileSystem() : undefined;
        if (filesystem) onTestFinished(() => filesystem.destroy());
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, filesystem ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode, stdout: "", stderr: quiet ? "" : "magick: unknown image property '%[unknown-property]'\n" });
        const written = filesystem ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta");
        expect(new TextDecoder().decode(written)).toBe("AB");
    });
}

for (const retained of [false, true]) for (const options of [["-regard-warnings"], ["-regard-warnings", "+regard-warnings"]]) {
    it(`keeps non-overlapping crop warnings successful (retained=${retained}, options=${options})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = await runMagickCli([...options, "-size", "2x1", "xc:red", "-crop", "1x1+8+8", "-depth", "8", "rgb:-"],
            retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("magick: geometry does not contain image '1x1+8+8'\n");
        expect(result.stdoutBytes).toEqual(new Uint8Array([255, 255, 255]));
    });
}

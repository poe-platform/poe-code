import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including the half-byte result for red 15 at contrast 10.
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each([
        ["0,10", "034b93059bf3cbd93a"],
        ["0x10", "034b93059bf3cbd93a"],
        ["0x9", "044b93069af1cad83b"],
        ["0x11", "014a93039bf4cbda39"],
    ])(`${mode}: rounds brightness-contrast %s like native`, async (geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", destination]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/a.ppm", input);
        await writeFuseFile(fs, "/out", destination);
        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];
        const args = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        }) : mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
}

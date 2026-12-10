import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./sigmoidal-outside-range-fixtures.json" with { type: "json" };

// Native PNG32 outputs decoded independently to RGBA8; compare every sample,
// including interior values, alpha, and the moderate/centered contrast controls.
const input = Uint8Array.from(Buffer.from(fixtures.input, "base64"));

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const { option, geometry, rgba } of fixtures.cases) {
        it(`${mode}: matches the full native ramp for ${option} ${geometry}`, async () => {
            const files = new Map([["rgba.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/rgba.png", input);
            const argv = ["rgba.png", option, geometry, "PNG32:out.png"];
            const args = createCommandArguments(argv);
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write() {} }
            }) : mode === "sync" ? runConvertCliSync(argv, files)
                : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode).toBe(0);
            const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!;
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([16, 16]);
            expect(decoded.data).toEqual(Uint8Array.from(Buffer.from(rgba, "base64")));
        });
    }
}

import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./contrast-precision-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: magick in.png [options] PNG32:out.png;
// decode the saved output with magick out.png -depth 8 rgba:-.
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each(fixtures.cases)(`${mode}: preserves contrast precision with $options`, async ({ options, rgba }) => {
        const input = Buffer.from(fixtures.input, "base64"), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>([["/in.png", input]]);
        await writeFuseFile(fs, "/in.png", input);
        const argv = ["/in.png", ...options, "PNG32:/out.png"];
        const args = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        }) : mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual([...Buffer.from(rgba, "hex")]);
    });
}

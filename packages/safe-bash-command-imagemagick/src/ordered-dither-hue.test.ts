import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

import fixtures from "./ordered-dither-hue-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2-31 Q16-HDRI, decoded PNG32 RGBA8.
const input = Buffer.from(fixtures.input, "base64");

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each(fixtures.cases)(`${mode}: matches native hue-space ordered dither $args`, async ({ args: options, first, hash }) => {
        const argv = ["in.png", ...options, "PNG32:out.png"];
        const files = new Map<string, Uint8Array>([["in.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, stderr).toBe(0);
        const output = decodeImage(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        expect([output.width, output.height]).toEqual([8, 8]);
        expect([...output.data.slice(0, 4)]).toEqual(first);
        expect(createHash("sha256").update(output.data).digest("hex")).toBe(hash);
    });
}

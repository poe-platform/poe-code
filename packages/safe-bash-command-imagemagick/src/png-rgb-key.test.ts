import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { inflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import fixture from "./png-rgb-key-fixture.json" with { type: "json" };

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each([...fixture.cases, { name: "invalid", args: ["-resize", "invalid", "PNG24:-"] }])(`${mode}: RGB transparency $name`, async test => {
        const input = Buffer.from(fixture.input, "base64");
        const sentinel = new TextEncoder().encode("existing destination");
        const files = new Map<string, Uint8Array>([["/input.png", input.slice()], ["/out.png", sentinel.slice()]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", input);
        await writeFuseFile(fs, "/out.png", sentinel);
        const argv = ["/input.png", ...test.args.slice(0, -1), test.args.at(-1)!.replace(":-", ":/out.png")];
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(chunk) { stderr += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk); } },
        }) : mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        const retained = mode === "command" || mode === "retained";
        expect(Buffer.from(retained ? await readFuseFile(fs, "/input.png") : files.get("/input.png")!)).toEqual(input);
        const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        if (!("rgba16Zlib" in test)) {
            expect(result.exitCode).not.toBe(0);
            expect(output).toEqual(sentinel);
            return;
        }
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        expect([output[24], output[25]]).toEqual([test.depth, test.color]);
        const image = decodeImage(output);
        const samples = image.data16 ?? Uint16Array.from(image.data, value => value * 257);
        const actual = Buffer.alloc(samples.length * 2);
        samples.forEach((value, index) => actual.writeUInt16BE(value, index * 2));
        expect(actual).toEqual(inflateSync(Buffer.from(test.rgba16Zlib, "base64")));
    });
}

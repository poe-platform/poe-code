import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMogrifyCommand, runMagickCliSync, runMogrifyCli } from "./index.js";

for (const mode of ["command", "buffered", "retained", "streamed", "sync"] as const) {
    it.each([
        { options: ["-resize", "50%", "-print", "%f %wx%h\\n"], stdout: "a.png 35x23\nb.png 35x23\n", width: 35, height: 23 },
        { options: ["-print", "%f:%w;", "-resize", "50%", "-print", "%f:%w\\n"], stdout: "a.png:70;a.png:35\nb.png:70;b.png:35\n", width: 35, height: 23 },
        { options: ["-print", "", "-resize", "50%"], stdout: "", width: 35, height: 23 },
        { options: ["-print", "--literal %%w\\n"], stdout: "--literal %w\n--literal %w\n", width: 70, height: 46 }
    ])(`prints per input while rewriting images (${mode}): $options`, async ({ options, stdout: expected, width, height }) => {
        const input = await sharp({ create: { width: 70, height: 46, channels: 3, background: "red" } }).png().toBuffer();
        const files = new Map([["a.png", input], ["b.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const argv = [...options, "a.png", "b.png"];
        let stdout = "", stderr = "";
        const sinks = {
            stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        };
        const argumentValues = createCommandArguments(argv);
        const result = mode === "command" ? await createMogrifyCommand().execute({
            command: "mogrify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(), ...sinks
        }) : mode === "sync" ? runMagickCliSync(["mogrify", ...argv], files)
            : await runMogrifyCli(argv, mode === "buffered" ? files : {
                filesystem: fs, cwd: "/", ...(mode === "streamed" ? sinks : {})
            });
        if ("stdout" in result) stdout += result.stdout;
        if ("stderr" in result) stderr += result.stderr;
        expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
        for (const name of files.keys()) {
            const bytes = mode === "buffered" || mode === "sync" ? files.get(name)! : await readFuseFile(fs, `/${name}`);
            expect(decodeImage(bytes)).toMatchObject({ width, height });
        }
    });
}

it("rejects a missing print argument without rewriting files", async () => {
    const input = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
    const files = new Map([["a.png", input]]);
    expect(await runMogrifyCli(["-print"], files)).toEqual({
        exitCode: 1, stdout: "", stderr: "mogrify: missing argument '-print'\n"
    });
    expect(files.get("a.png")).toEqual(input);
});

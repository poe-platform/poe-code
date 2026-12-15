import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow Tests/images/no_palette_with_background.gif, revision
// 9990410f002fe8e8667511e53f7454d71cb8fbda. Native ImageMagick 7.1.2-32
// rejects incomplete image subblocks, but accepts empty rasters during ping.
const original = Uint8Array.from(Buffer.from("4749463837610100010080ff000000000101012c000000000100010000080400010404002c000000000100010000080400010404003b", "hex"));
const inputs = [
    { name: "original", bytes: original, frames: 2, complete: true },
    { name: "single", bytes: Uint8Array.of(...original.subarray(0, 36), 59), frames: 1, complete: true },
    { name: "empty", bytes: Uint8Array.of(...original.subarray(0, 47), 0, 59), frames: 2, complete: true },
    { name: "truncated", bytes: original.subarray(0, 47), frames: 2, complete: false },
    { name: "short-block", bytes: original.subarray(0, 50), frames: 2, complete: false }
];

for (const route of ["sync", "buffered", "retained", "command"] as const) {
    for (const input of inputs) for (const flags of [[], ["-ping"], ["-format", "%n|%w|%h\n"], ["-verbose"], ["convert"]]) {
        it(`validates GIF ${input.name} (${route}, ${flags.join(" ") || "default"})`, async () => {
            const convert = flags[0] === "convert", summary = flags.length === 0 || flags[0] === "-ping";
            const valid = input.complete && (summary || input.name !== "empty");
            const destination = new TextEncoder().encode("keep this exact");
            const files = new Map([["/input.gif", input.bytes.slice()], ["/out.png", destination]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
            const args = convert ? ["/input.gif", "/out.png"] : [...flags, "/input.gif"];
            let stdout = "", stderr = "";
            const result = route === "command" ? await (convert ? createMagickCommand() : createIdentifyCommand()).execute({
                command: convert ? "magick" : "identify", args, cwd: "/", env: {}, fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : route === "sync" ? (convert ? runMagickCliSync : runIdentifyCliSync)(args, files)
                : await (convert ? runMagickCli : runIdentifyCli)(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
            const output = { stdout, stderr, ...result };
            expect(output.exitCode).toBe(valid ? 0 : 1);
            if (valid) {
                expect(output.stderr).toBe("");
                if (summary) {
                    const lines = output.stdout.trim().split("\n");
                    expect(lines).toHaveLength(input.frames);
                    for (const line of lines) expect(line).toContain("GIF 1x1");
                }
            } else {
                expect(output.stderr).toContain("GIF");
                if (summary) expect(output.stderr).toContain("Corrupt GIF image data");
                if (convert) expect(route === "command" || route === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(destination);
            }
            expect(route === "command" || route === "retained" ? await readFuseFile(fs, "/input.gif") : files.get("/input.gif")).toEqual(input.bytes);
        });
    }
    for (const input of inputs.filter(input => !input.complete)) for (const selector of ["[0]", "[1]", "[0-1]"]) {
        it(`preserves selected GIF ping ${input.name}${selector} (${route})`, async () => {
            const fs = createMemoryFuseFileSystem(), files = new Map([["/input.gif", input.bytes]]);
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/input.gif", input.bytes);
            const args = ["-ping", `/input.gif${selector}`];
            let stdout = "", stderr = "";
            const result = route === "command" ? await createIdentifyCommand().execute({
                command: "identify", args, cwd: "/", env: {}, fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : route === "sync" ? runIdentifyCliSync(args, files)
                : await runIdentifyCli(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
            const output = { stdout, stderr, ...result };
            expect(output).toMatchObject({ exitCode: 0, stderr: "" });
            expect(output.stdout.trim().split("\n")).toHaveLength(selector === "[0-1]" ? 2 : 1);
        });
    }
}

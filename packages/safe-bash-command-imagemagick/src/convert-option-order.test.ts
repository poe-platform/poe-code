import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const input = Buffer.from("P3\n4 2\n255\n255 0 0  0 255 0  0 0 255  255 255 255\n0 0 0  255 255 0  0 255 255  255 0 255\n");
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    for (const entry of ["convert", "magick convert"] as const) {
        async function run(args: string[]) {
            const files = new Map([["in.ppm", input]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.ppm", input);
            const argv = entry === "convert" ? args : ["convert", ...args];
            if (mode !== "command") {
                return mode === "sync" ? (entry === "convert" ? runConvertCliSync : runMagickCliSync)(argv, files)
                    : (entry === "convert" ? runConvertCli : runMagickCli)(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            }
            const stdout: Uint8Array[] = [];
            let stderr = "";
            const argumentValues = createCommandArguments(argv);
            const result = await (entry === "convert" ? createConvertCommand() : createMagickCommand()).execute({
                command: entry === "convert" ? "convert" : "magick", args: argumentValues.args, argumentValues,
                cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal,
                stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            });
            return { exitCode: result.exitCode, stderr, stdout: "", stdoutBytes: Buffer.concat(stdout) };
        }
        it.each([
            ["-resize", "50%"], ["-rotate", "90"], ["-flip"], ["-thumbnail", "2x2"],
            ["-strip", "-quality", "80", "-thumbnail", "2x2"], ["-negate"], ["-trim"],
            ["-crop", "2x1+0+0"], ["-bordercolor", "red", "-border", "1"],
            ["-colorspace", "gray"], ["-blur", "0x1"],
            ["-resize", "50%", "-rotate", "90"],
            ["-resize", "50%", "-format", "%wx%h"],
            ["-border", "1", "-bordercolor", "blue"], ["-negate", "-channel", "R"],
        ])(`applies leading operators (${mode}, ${entry}): %j`, async (...operators) => {
            const before = await run([...operators, "in.ppm", "-depth", "8", "pam:-"]);
            const after = await run(["in.ppm", ...operators, "-depth", "8", "pam:-"]);
            expect(after.exitCode).toBe(0);
            expect(before.exitCode, before.stderr).toBe(0);
            expect(before.stdoutBytes).toEqual(after.stdoutBytes);
        });
        it(`keeps input settings and does not repeat operators on later inputs (${mode}, ${entry})`, async () => {
            const result = await run(["-resize", "50%", "-size", "4x2", "xc:red", "-rotate", "90", "xc:blue", "+append", "-depth", "8", "pam:-"]);
            const expected = await run(["-size", "4x2", "xc:red", "-resize", "50%", "-rotate", "90", "xc:blue", "+append", "-depth", "8", "pam:-"]);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stdoutBytes).toEqual(expected.stdoutBytes);
        });
        it(`applies leading operators to consecutive inputs (${mode}, ${entry})`, async () => {
            const result = await run(["-resize", "50%", "in.ppm", "in.ppm", "+append", "-depth", "8", "pam:-"]);
            const expected = await run(["in.ppm", "in.ppm", "-resize", "50%", "+append", "-depth", "8", "pam:-"]);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stdoutBytes).toEqual(expected.stdoutBytes);
        });
    }
}

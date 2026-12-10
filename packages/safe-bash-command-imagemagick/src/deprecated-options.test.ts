import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: deprecated options fail with 1, unknown options with 11.
for (const mode of ["buffered", "sync", "retained", "command"] as const) {
    it.each([
        { options: ["+shade", "30x45"], exitCode: 1, error: "option deprecated, unable to execute '+shade' at CLI arg 2" },
        { options: ["+shade"], exitCode: 1, error: "option deprecated, unable to execute '+shade' at CLI arg 2" },
        { options: ["-depth", "8", "+shade", "30x45"], exitCode: 1, error: "option deprecated, unable to execute '+shade' at CLI arg 4" },
        { options: ["-depth", "8", "+shade"], exitCode: 1, error: "option deprecated, unable to execute '+shade' at CLI arg 4" },
        { options: ["(", "-depth", "8", "+shade", "30x45", ")"], exitCode: 1, error: "option deprecated, unable to execute '+shade' at CLI arg 5" },
        { options: ["+color-threshold", "red-red"], exitCode: 1, error: "option deprecated, unable to execute '+color-threshold' at CLI arg 2" },
        { options: ["(", "+color-threshold", "red-red", ")"], exitCode: 1, error: "option deprecated, unable to execute '+color-threshold' at CLI arg 3" },
        { options: ["-color-threshold", "red-red"], exitCode: 0, error: "", pixels: [255, 255, 255, 255] },
        { options: ["+print", "hello"], exitCode: 1, error: "option deprecated, unable to execute '+print' at CLI arg 2" },
        { options: ["-format", "X", "+identify"], exitCode: 1, error: "option deprecated, unable to execute '+identify' at CLI arg 4" },
        { options: ["(", "+print", "hello", ")"], exitCode: 1, error: "option deprecated, unable to execute '+print' at CLI arg 3" },
        { options: ["(", "-format", "X", "+identify", ")"], exitCode: 1, error: "option deprecated, unable to execute '+identify' at CLI arg 5" },
        { options: ["+roll", "+1+1"], exitCode: 1, error: "option deprecated, unable to execute '+roll' at CLI arg 2" },
        { options: ["+chop", "1x1"], exitCode: 1, error: "option deprecated, unable to execute '+chop' at CLI arg 2" },
        { options: ["+shave"], exitCode: 1, error: "option deprecated, unable to execute '+shave' at CLI arg 2" },
        { options: ["+shave", "1x1+1+1"], exitCode: 1, error: "option deprecated, unable to execute '+shave' at CLI arg 2" },
        { options: ["(", "+shave", ")"], exitCode: 1, error: "option deprecated, unable to execute '+shave' at CLI arg 3" },
        { options: ["+splice", "1x1"], exitCode: 1, error: "option deprecated, unable to execute '+splice' at CLI arg 2" },
        { options: ["-gravity", "center", "+roll", "+1+1"], exitCode: 1, error: "option deprecated, unable to execute '+roll' at CLI arg 4" },
        { options: ["-gravity", "center", "+chop", "1x1"], exitCode: 1, error: "option deprecated, unable to execute '+chop' at CLI arg 4" },
        { options: ["-gravity", "center", "+splice", "1x1"], exitCode: 1, error: "option deprecated, unable to execute '+splice' at CLI arg 4" },
        { options: ["(", "-gravity", "center", "+roll", "+1+1", ")"], exitCode: 1, error: "option deprecated, unable to execute '+roll' at CLI arg 5" },
        { options: ["(", "-gravity", "center", "+chop", "1x1", ")"], exitCode: 1, error: "option deprecated, unable to execute '+chop' at CLI arg 5" },
        { options: ["(", "-gravity", "center", "+splice", "1x1", ")"], exitCode: 1, error: "option deprecated, unable to execute '+splice' at CLI arg 5" },
        { options: ["+colors"], exitCode: 1, error: "option deprecated, unable to execute '+colors'" },
        { options: ["+color-matrix", "1"], exitCode: 1, error: "option deprecated, unable to execute '+color-matrix'" },
        { options: ["-color-matrix", "1"], exitCode: 0, error: "" },
        { options: ["-made-up-matrix"], exitCode: 11, error: "unrecognized option '-made-up-matrix'" },
        { options: ["+solarize"], exitCode: 1, error: "option deprecated, unable to execute '+solarize'" },
        { options: ["+separate"], exitCode: 1, error: "option deprecated, unable to execute '+separate'" },
        { options: ["-separate"], exitCode: 0, error: "", pixels: [255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255] },
        { options: ["-made-up-separate"], exitCode: 11, error: "unrecognized option '-made-up-separate'" },
        { options: ["+reverse"], exitCode: 1, error: "option deprecated, unable to execute '+reverse'" },
        { options: ["-reverse"], exitCode: 0, error: "" },
        { options: ["xc:blue", "xc:red", "+append", "+unique-colors"], exitCode: 1, error: "option deprecated, unable to execute '+unique-colors'" },
        { options: ["xc:blue", "xc:red", "+append", "+sort-pixels"], exitCode: 1, error: "option deprecated, unable to execute '+sort-pixels'" },
        { options: ["xc:blue", "xc:red", "+append", "-unique-colors"], exitCode: 0, error: "", pixels: [255, 0, 0, 255, 0, 0, 255, 255] },
        { options: ["xc:blue", "xc:red", "+append", "-sort-pixels"], exitCode: 0, error: "", pixels: [0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255] },
        { options: ["+bogus"], exitCode: 11, error: "unrecognized option '+bogus'" },
        { options: ["-colors", "2"], exitCode: 0, error: "" }
    ])(`matches native status and destination for $options (${mode})`, async ({ options, exitCode, error, pixels }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["out", original]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out", original);
        const args = ["xc:red", ...options, "-depth", "8", "rgba:out"];
        let stdout = "", stderr = "";
        const argumentValues = createCommandArguments(args);
        const result = mode === "command" ? { ...await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }), stdout, stderr } : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(exitCode);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(error ? `magick: ${error}\n` : "");
        expect(mode === "buffered" || mode === "sync" ? files.get("out") : await readFuseFile(filesystem, "/out"))
            .toEqual(exitCode === 0 ? Uint8Array.from(pixels ?? [255, 0, 0, 255]) : original);
    });
}

it.each(["+reverse", "-reverse"])("matches the native info output for %s", async option => {
    const argumentValues = createCommandArguments(["xc:red", option, "-format", "%w", "info:-"]);
    let stdout = "", stderr = "";
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: (fixtureFs1),
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(option === "+reverse" ? 1 : 0);
    expect(stdout).toBe(option === "+reverse" ? "" : "1");
    expect(stderr).toBe(option === "+reverse" ? "magick: option deprecated, unable to execute '+reverse'\n" : "");
});

it.each([
    { options: ["+print", "hello"], exitCode: 1, stdout: "", error: "option deprecated, unable to execute '+print' at CLI arg 2" },
    { options: ["-format", "X", "+identify"], exitCode: 1, stdout: "", error: "option deprecated, unable to execute '+identify' at CLI arg 4" },
    { options: ["-madeup"], exitCode: 11, stdout: "", error: "unrecognized option '-madeup'" }
])("matches native output with a null destination for $options", async ({ options, exitCode, stdout, error }) => {
    const argumentValues = createCommandArguments(["xc:red", ...options, "null:"]);
    let actualStdout = "", stderr = "";
    const fixtureFs2 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs2.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: (fixtureFs2),
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(exitCode);
    expect(actualStdout).toBe(stdout);
    expect(stderr).toBe(error ? `magick: ${error}\n` : "");
});

it.each([{ operands: [] }, { operands: ["1x1+1+1"] }])("rejects +shave before formatted info output with operands $operands", async ({ operands }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const header = new TextEncoder().encode("P6\n4 3\n255\n");
    await writeFuseFile(filesystem, "/grid.ppm", new Uint8Array([...header, ...Array.from({ length: 36 }, (_, i) => i * 7)]));
    const argumentValues = createCommandArguments(["grid.ppm", "+shave", ...operands, "-format", "%wx%h", "info:"]);
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe("magick: option deprecated, unable to execute '+shave' at CLI arg 2\n");
});

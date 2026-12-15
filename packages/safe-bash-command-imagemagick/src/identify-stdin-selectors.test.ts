import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createIdentifyCommand, createMagickCommand, runIdentifyCli } from "./index.js";

// Pillow-generated three-frame GIF; outputs recorded with ImageMagick 7.1.2-37.
const bytes = Buffer.from("R0lGODlhCAAGAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEDAAAh/g1maXJzdCBjb21tZW50ACH5BAQDAAAALAAAAAAIAAYAAAgOAAEIHEiwoMGDCBMODAgAIfkECQcAAQAsAAAAAAgABgCBAIAAAAAAAAAAAAAACA4AAQgcSLCgwYMIEw4MCAAh+QQMCwAAACwAAAAACAAGAIEAAP8AAAAAAAAAAAAIDgABCBxIsKDBgwgTDgwIADs=", "base64");
const format = ["-ping", "-format", "%s %w %h %n %T %D %c\\n"];

it.each([
    ["", "0 8 6 3 3 None first comment\n1 8 6 3 7 Background \n2 8 6 3 11 Previous \n"],
    ["[0]", "0 8 6 1 3 None first comment\n"],
    ["[1]", "1 8 6 1 7 Background \n"],
    ["[2]", "2 8 6 1 11 Previous \n"],
    ["[2,0,2]", "2 8 6 3 11 Previous \n0 8 6 3 3 None first comment\n2 8 6 3 11 Previous \n"],
    ["[2-1]", "2 8 6 2 11 Previous \n1 8 6 2 7 Background \n"],
    ["[-1]", "2 8 6 1 11 Previous \n"],
])("selects bare stdin frames %s through the async SDK", async (selector, stdout) => {
    const expected = { exitCode: 0, stdout, stderr: "" };
    for (const path of ["-", "gif:-", "/input.gif"]) {
        expect(await runIdentifyCli([...format, path + selector], new Map([["/input.gif", bytes]]), bytes)).toEqual(expected);
    }
});

for (const route of ["sdk", "identify", "magick"] as const) {
    it.each([
        { operand: "-[2,0,2]", exitCode: 0, stdout: "2 8 6 3 11 Previous \n0 8 6 3 3 None first comment\n2 8 6 3 11 Previous \n", error: "" },
        { operand: "-[9]", exitCode: 1, stdout: "", error: "invalid image index 9" },
        { operand: "-[1 2]", exitCode: 1, stdout: "", error: "invalid image index '1 2'" },
        { operand: "-[oops]", exitCode: 1, stdout: "", error: "unable to open image" },
        { operand: "-[]", exitCode: 1, stdout: "", error: "unable to open image" },
        { operand: "-[1", exitCode: 1, stdout: "", error: "unrecognized option '-[1'" },
        { operand: "-bogus[1]", exitCode: 1, stdout: "", error: "unrecognized option '-bogus[1]'" },
        { operand: "+bogus", exitCode: 1, stdout: "", error: "unrecognized option '+bogus'" },
    ])(`${route}: preserves selected stdin output and diagnostics for $operand`, async ({ operand, exitCode, stdout: expectedOutput, error }) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const original = Buffer.from(bytes);
        const stdin = (async function* () {
            for (let offset = 0; offset < bytes.length; offset += 17) yield bytes.subarray(offset, offset + 17);
        })();
        const args = [...format, operand];
        let stdout = "", stderr = "", result;
        if (route === "sdk") {
            result = await runIdentifyCli(args, { filesystem, cwd: "/", stdin });
            ({ stdout, stderr } = result);
        } else {
            const command = route === "magick" ? createMagickCommand() : createIdentifyCommand();
            const argumentValues = createCommandArguments(route === "magick" ? ["identify", ...args] : args);
            result = await command.execute({
                command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
                signal: new AbortController().signal, stdin,
                stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
                stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
            });
        }
        expect(result.exitCode).toBe(exitCode);
        expect(stdout).toBe(expectedOutput);
        if (error) expect(stderr).toContain(error);
        else expect(stderr).toBe("");
        expect(bytes).toEqual(original);
        expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
    });
}

it("reports missing selected stdin and propagates stream failures after cleanup", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = [...format, "-[1]"];
    const missing = await runIdentifyCli(args, { filesystem, cwd: "/" });
    expect(missing).toMatchObject({ exitCode: 1, stdout: "" });
    expect(missing.stderr).toContain("unable to open image");
    const failure = new Error("stdin failed");
    let finished = false;
    const stdin = (async function* () {
        try { yield bytes.subarray(0, 17); throw failure; }
        finally { finished = true; }
    })();
    await expect(runIdentifyCli(args, { filesystem, cwd: "/", stdin })).rejects.toBe(failure);
    expect(finished).toBe(true);
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
});

import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli } from "./index.js";
import fixture from "./fixtures/convert-input-verbose.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, with paths and timing normalized.
const inputSummary = "/in.pam PAM 5x3 5x3+0+0 16-bit TrueColor sRGB 187B 0.000u 0:00.000\n";
const outputSummary = "/in.pam=>/out.raw PAM 5x3 5x3+0+0 16-bit sRGB 120B 0.000u 0:00.000\n";

for (const retained of [false, true]) {
    it.each([
        { before: [], after: [], stderr: "", stdout: "" },
        { before: ["-verbose"], after: [], stderr: inputSummary, stdout: outputSummary },
        { before: ["-verbose", "+verbose"], after: [], stderr: "", stdout: "" },
        { before: ["-verbose"], after: ["+verbose"], stderr: inputSummary, stdout: "" },
        { before: [], after: ["-verbose"], stderr: "", stdout: outputSummary },
        { before: ["-quiet", "-regard-warnings", "-verbose", "--"], after: [], stderr: inputSummary, stdout: outputSummary }
    ])(`reports the input at read time (retained=${retained}, $before, $after)`, async ({ before, after, stderr, stdout }) => {
        const bytes = Buffer.from(fixture.input, "hex");
        const files = new Map<string, Uint8Array>([["/in.pam", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", bytes);
        const args = [...before, "/in.pam", ...after, "-flip", "RGBA:/out.raw"];
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
        expect(result).toEqual({ exitCode: 0, stdout, stderr });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(fixture.output);
    });
}

it.each(["success", "stderr limit", "stdout limit", "cancel"])("streams the input summary through command sinks: %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const refusal = new Error(mode);
    const args = createCommandArguments(["-verbose", "/in.pam", "-flip", "RGBA:/out.raw"]);
    let stdout = "", stderr = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: controller.signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (mode === "stdout limit") throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write(bytes) {
            if (mode === "stderr limit" && !stderr) {
                stderr = "refused";
                throw refusal;
            }
            stderr += new TextDecoder().decode(bytes);
            if (mode === "cancel") controller.abort(refusal);
        } }
    });
    if (mode === "success") {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(outputSummary);
        expect(stderr).toBe(inputSummary);
        expect(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex")).toBe(fixture.output);
    } else {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
        expect(stderr).toBe(mode === "stderr limit" ? "refused" : inputSummary);
        if (mode !== "stdout limit") await expect(readFuseFile(fs, "/out.raw")).rejects.toMatchObject({ code: "ENOENT" });
    }
});

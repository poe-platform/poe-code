import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { expect, it, onTestFinished, vi } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli } from "./index.js";
import fixture from "./fixtures/convert-features.json" with { type: "json" };

for (const retained of [false, true]) {
    it.each([
        { options: [], warning: false, argument: 0 },
        { options: ["-features", "1"], warning: true, argument: 2 },
        { options: ["(", "-features", "1", ")"], warning: true, argument: 3 },
        { options: ["-quiet", "-features", "1"], warning: false, argument: 0 },
        { options: ["-features", "1", "-quiet"], warning: true, argument: 2 },
        { options: ["-quiet", "+quiet", "-features", "1"], warning: true, argument: 4 },
    ])(`preserves recorded pixels and warns in argument order (retained=${retained}, $options)`, async ({ options, warning, argument }) => {
        const bytes = Buffer.from(fixture.input, "hex");
        const files = new Map<string, Uint8Array>([["/in.pam", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) await writeFuseFile(filesystem, "/in.pam", bytes);
        const args = ["/in.pam", ...options, "-flip", "RGBA:/out.raw"];

        const result = retained
            ? await runMagickCli(args, { filesystem, cwd: "/" })
            : await runConvertCli(args, files);

        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: warning
            ? fixture.stderr.replace("CLI arg 2", `CLI arg ${argument}`) : "" });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(fixture.output);
    });
}

it.each(["success", "stderr limit", "stdout limit", "cancel"])("preserves command sinks and cancellation: %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = Buffer.from(fixture.input, "hex");
    await writeFuseFile(fs, "/in.pam", bytes);
    const controller = new AbortController(), reason = new Error(mode);
    const argumentValues = createCommandArguments(["/in.pam", "-features", "1", "-flip", "RGBA:-"]);
    const stdout: number[] = [];
    let stderr = "";
    const inputCheck = vi.fn(() => { if (mode === "cancel") controller.abort(reason); });
    const context = {
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
        signal: controller.signal, stdin: (async function* () {})(),
        inputBudget: { maxBytes: bytes.length, check: inputCheck },
        stdout: { async write(chunk: Uint8Array) {
            if (mode === "stdout limit") throw reason;
            stdout.push(...chunk);
        } },
        stderr: { async write(chunk: Uint8Array) {
            if (mode === "stderr limit") throw reason;
            stderr += new TextDecoder().decode(chunk);
        } }
    };

    const result = createMagickCommand().execute(context);
    if (mode === "success") {
        expect(await result).toEqual({ exitCode: 0 });
        expect(Buffer.from(stdout).toString("hex")).toBe(fixture.output);
        expect(stderr).toBe(fixture.stderr);
        const baseline = createCommandArguments(["/in.pam", "-flip", "RGBA:-"]);
        const baselineInputCheck = vi.fn();
        expect(await createMagickCommand().execute({ ...context, args: baseline.args, argumentValues: baseline,
            inputBudget: { maxBytes: bytes.length, check: baselineInputCheck }
        })).toEqual({ exitCode: 0 });
        expect(inputCheck.mock.calls.length).toBeGreaterThan(0);
        expect(inputCheck.mock.calls).toEqual(baselineInputCheck.mock.calls);
    } else if (mode === "stdout limit") {
        expect(await result).toEqual({ exitCode: 1 });
        expect(stdout).toEqual([]);
        expect(stderr).toBe(fixture.stderr + "magick: stdout limit\n");
    } else {
        await expect(result).rejects.toBe(reason);
        expect(stderr).toBe("");
        if (mode === "cancel") expect(stdout).toEqual([]);
    }
    expect(Buffer.from(await readFuseFile(fs, "/in.pam")).toString("hex")).toBe(fixture.input);
});

it("preserves the destination when the converted file exceeds its output budget", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", Buffer.from(fixture.input, "hex"));
    const original = Uint8Array.of(42);
    await writeFuseFile(fs, "/out.raw", original);
    const argumentValues = createCommandArguments(["/in.pam", "-features", "1", "-flip", "RGBA:/out.raw"]);
    let stderr = "";
    const context: CommandContext = {
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        registerCleanup() {}
    };
    bindFileOutputBudget(context, () => ({ async write() { throw new Error("output budget exceeded"); } }));
    expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(stderr).toBe(fixture.stderr + "magick: output budget exceeded\n");
    expect(await readFuseFile(fs, "/out.raw")).toEqual(original);
});

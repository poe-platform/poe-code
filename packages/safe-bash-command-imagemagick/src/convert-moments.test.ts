import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli } from "./index.js";
import fixture from "./fixtures/convert-moments.json" with { type: "json" };

for (const mode of ["map", "command"] as const) {
    it.each([
        { options: ["-moments"], positions: [2] },
        { options: [], positions: [] },
        { options: ["-quiet", "-moments"], positions: [] },
        { options: ["-moments", "-quiet"], positions: [2] },
        { options: ["-quiet", "-moments", "+quiet", "-moments"], positions: [5] },
    ])(`preserves conversion pixels and moments warnings (${mode}): $options`, async ({ options, positions }) => {
        const input = Buffer.from(fixture.input, "hex");
        const files = new Map([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const args = ["/in.pam", ...options, "-flip", "RGBA:/out.raw"];
        let stdout = "", stderr = "";
        const result = mode === "map" ? await runConvertCli(args, files) : await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode).toBe(0);
        expect(mode === "map" ? result : { ...result, stdout, stderr }).toEqual({
            exitCode: 0, stdout: "", stderr: positions.map(position => fixture.warning.replace("arg 2", `arg ${position}`)).join(""),
        });
        const output = mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(Buffer.from(output).toString("hex")).toBe(fixture.output);
    });
}

it.each(["stdout", "stderr", "abort"] as const)("propagates %s refusal with moments enabled", async refusal => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const reason = new Error(`${refusal} refused`);
    let outputBytes = 0, warningBytes = 0;
    const result = createMagickCommand().execute({
        command: "magick", args: createCommandArguments(["/in.pam", "-moments", "-flip", "RGBA:-"]).args,
        cwd: "/", env: {}, fs: filesystem, stdin: (async function* () {})(), signal: controller.signal,
        stdout: { async write(bytes) {
            if (refusal === "stdout" && outputBytes + bytes.length > 119) throw reason;
            outputBytes += bytes.length;
        } },
        stderr: { async write(bytes) {
            if (refusal === "stderr" && warningBytes + bytes.length > fixture.warning.length - 1) throw reason;
            warningBytes += bytes.length;
            if (refusal === "abort") controller.abort(reason);
        } },
    });
    if (refusal === "stdout") await expect(result).resolves.toEqual({ exitCode: 1 });
    else await expect(result).rejects.toBe(reason);
    if (refusal === "stdout") expect(outputBytes).toBeLessThan(120);
    if (refusal === "stderr") expect(warningBytes).toBe(0);
    if (refusal === "abort") expect(warningBytes).toBe(fixture.warning.length);
});

import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./verbose-fractional-entropy-fixtures.json" with { type: "json" };

// Real-image derivatives, verified with native ImageMagick Q16-HDRI.
for (const fixture of fixtures) for (const operation of [[], ["-evaluate", "Add", "0"], ["-evaluate", "Divide", "2"]]) {
    it(`${fixture.name} preserves verbose entropy after ${operation.join(" ") || "identity"} through every route`, async () => {
        const bytes = Buffer.from(fixture.png, "base64"), files = new Map([["/input.png", bytes]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", bytes);
        const args = ["/input.png", ...operation, "-verbose", "info:"];
        const entropy = fixture.name === "pair.png" ? "1" : "0.993083";
        const verify = (result: { exitCode: number; stdout: string; stderr: string }) => {
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(result.stdout.split("\n").filter(line => line.trimStart().startsWith("entropy:")))
                .toEqual(Array(fixture.name === "pair.png" ? 4 : 1).fill(`      entropy: ${entropy}`));
            if (fixture.name === "pair.png" && operation.includes("Divide")) {
                expect(result.stdout).toContain("min: 0.5  (0.00196078)");
                expect(result.stdout).toContain("max: 1 (0.00392157)");
            }
        };
        verify(runMagickCliSync(args, files));
        const formatted = ["/input.png", ...operation, "-format", "%[entropy]", "info:"];
        expect(runMagickCliSync(formatted, files)).toEqual({ exitCode: 0, stdout: entropy, stderr: "" });
        for (const input of [files, { filesystem: fs, cwd: "/" }]) {
            verify(await runMagickCli(args, input));
            expect(await runMagickCli(formatted, input)).toEqual({ exitCode: 0, stdout: entropy, stderr: "" });
        }
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        verify({ ...result, stdout, stderr });
    });
}

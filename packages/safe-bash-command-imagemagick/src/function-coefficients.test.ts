import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCliSync } from "./index.js";

it.each([
    ["1-0.25", [0, 0, 32, 64]],
    ["1,-0.25", [0, 0, 32, 64]],
    ["1e-1,0", [3, 6, 10, 13]],
] as const)("matches native signed Polynomial coefficients %s", async (parameters, expected) => {
    const args = createCommandArguments(["xc:#20406080", "-function", "Polynomial", parameters, "-depth", "8", "rgba:-"]);
    const stdout: number[] = [];
    let stderr = "";
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: (fixtureFs1),
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(...bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(stdout).toEqual(expected);
});

    for (const separator of [",", " ", " , ", "\t"]) {
        it.each([
            { operation: "Polynomial", coefficients: [0.5, 0.2], expected: [64, 101, 161, 255] },
            { operation: "Sinusoid", coefficients: [1, 90, 0.5, 0.5], expected: [232, 28, 210, 255] },
        ])(`matches native $operation coefficients separated by ${JSON.stringify(separator)} via sync`, async ({ operation, coefficients, expected }) => {
            const input = await sharp(Uint8Array.from([25, 100, 220]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
            const argv = ["/input.png", "-function", operation, coefficients.join(separator), "/out.png"];
            const files = new Map([["/input.png", input]]);

            {
                const result = runConvertCliSync(argv, files);
                expect(result.exitCode).toBe(0);
            }
            const output = files.get("/out.png")!;
            expect([...decodeImage(output).data]).toEqual(expected);
        });
    }

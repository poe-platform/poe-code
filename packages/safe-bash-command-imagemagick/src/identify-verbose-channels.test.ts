import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-verbose-channels-fixtures.json" with { type: "json" };

// PDFium a84323421e94f484faca52dd9d027934eba42ab8:
// testing/resources/pixel/axial_shading_point_at_border_no_extend_expected.pdf.0.png.
// Controls add one tRNS entry or re-encode as PNG24; counts from ImageMagick 7.1.2-32.
for (const ping of [false, true]) {
    it.each(fixtures)(`reports native verbose channels for $name (ping=${ping})`, async fixture => {
        const bytes = Buffer.from(fixture.bytes, "base64"), original = new Uint8Array(bytes);
        const path = "/input.png", files = new Map([[path, bytes]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, path, bytes);
        const args = [...(ping ? ["-ping"] : []), "-verbose", path];
        const verify = (result: { exitCode: number; stdout: string; stderr: string }) => {
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout.split("\n").filter(line => line.startsWith("  Channels:"))).toEqual([`  Channels: ${fixture.count}`]);
        };
        verify(runIdentifyCliSync(args, files));
        verify(await runIdentifyCli(args, files));
        verify(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }));
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues,
            fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        verify({ ...result, stdout, stderr });
        const formatArgs = [...args.slice(0, -1), "-format", "%[channels]", path];
        expect(runIdentifyCliSync(formatArgs, files)).toEqual({ exitCode: 0, stdout: fixture.channels, stderr: "" });
        expect(await runIdentifyCli(formatArgs, { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stdout: fixture.channels, stderr: "" });
        expect(bytes).toEqual(Buffer.from(original));
        expect(await readFuseFile(fs, path)).toEqual(original);
    });
}

it.each(fixtures)("shares verbose channel reporting with magick info and inline identify for $name", async fixture => {
    const path = "/input.png", bytes = Buffer.from(fixture.bytes, "base64"), files = new Map([[path, bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, path, bytes);
    for (const output of [["info:"], ["-identify", "null:"]]) {
        const args = [path, "-verbose", ...output];
        for (const result of [runMagickCliSync(args, files), await runMagickCli(args, { filesystem: fs, cwd: "/" })]) {
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stdout).toContain(`  Channels: ${fixture.count}\n`);
        }
    }
});

import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-features-fixtures.json" with { type: "json" };

it.each(fixtures.cases)("matches recorded texture features for $name through sync and retained SDKs", async fixture => {
    const bytes = Buffer.from(fixture.input, "base64"), files = new Map([["/in.ppm", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", bytes);
    const args = ["-features", String(fixture.distance), "-verbose", "/in.ppm"];
    const converted = ["/in.ppm", "-features", String(fixture.distance), "-verbose", "info:"];
    const identified = [runIdentifyCliSync(args, files)], conversions = [runMagickCliSync(converted, files)];
    for (const input of [files, { filesystem: fs, cwd: "/" }]) {
        identified.push(await runIdentifyCli(args, input));
        conversions.push(await runMagickCli(converted, input));
    }
    for (const result of identified) {
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdout).toContain(fixture.features.trimEnd());
    }
    for (const result of conversions) {
        expect(result).toMatchObject({ exitCode: 0, stderr: 'magick: option has been replaced \'-features\', use "-verbose -define identify:features=" at CLI arg 2\n' });
        expect(result.stdout).toContain(fixture.features.trimEnd());
    }
});

it("exposes features through the real command and honors reset and custom formatting", async () => {
    const fs = createMemoryFuseFileSystem(), fixture = fixtures.cases[1]!;
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", Buffer.from(fixture.input, "base64"));
    const argumentValues = createCommandArguments(["identify", "-features", "1", "-verbose", "/in.ppm"]);
    let stdout = "";
    const result = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0);
    expect(stdout).toContain(fixture.features.trimEnd());
    const input = { filesystem: fs, cwd: "/" };
    expect((await runIdentifyCli(["-features", "1", "+features", "-verbose", "/in.ppm"], input)).stdout).not.toContain("Channel features");
    expect((await runIdentifyCli(["-features", "1", "-format", "%w", "/in.ppm"], input)).stdout).toBe("3");
});

it.each(["", "-1", "0", "1.5", "NaN", "Infinity", "9007199254740992"])("rejects invalid distance %j without replacing output", async distance => {
    const bytes = Buffer.from(fixtures.cases[0]!.input, "base64"), keep = Uint8Array.of(42);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", bytes);
    await writeFuseFile(fs, "/out.png", keep);
    const files = new Map<string, Uint8Array>([["/in.ppm", bytes], ["/out.png", keep]]);
    for (const input of [files, { filesystem: fs, cwd: "/" }]) {
        expect((await runIdentifyCli(["-features", distance, "-verbose", "/in.ppm"], input)).exitCode).not.toBe(0);
        expect((await runMagickCli(["/in.ppm", "-features", distance, "/out.png"], input)).exitCode).not.toBe(0);
    }
    expect(files.get("/out.png")).toEqual(keep);
    expect(await readFuseFile(fs, "/out.png")).toEqual(keep);
});

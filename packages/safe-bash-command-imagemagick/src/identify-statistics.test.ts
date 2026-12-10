import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-statistics-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2 Q16-HDRI, identical encoded inputs. Allow rounding and tiny
// floating-point residuals in otherwise zero skewness.
it.each(fixtures)("reports native verbose statistics for $name through every route", async ({ png, statistics, formatted: expectedMetrics }) => {
    const bytes = Buffer.from(png, "base64"), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const verify = (stdout: string) => {
        expect(stdout).not.toContain("  Entropy:");
        expect(stdout.split("\n").filter(line => line.trimStart().startsWith("entropy:")))
            .toEqual(statistics.trimEnd().split("\n").filter(line => line.trimStart().startsWith("entropy:")));
        const start = stdout.indexOf("  Channel statistics:\n");
        expect(start).toBeGreaterThanOrEqual(0);
        const actual = stdout.slice(start).split("\n"), expected = statistics.trimEnd().split("\n");
        for (let i = 0; i < expected.length; i++) {
            const line = expected[i]!, colon = line.indexOf(":");
            expect(actual[i]?.slice(0, colon + 1)).toBe(line.slice(0, colon + 1));
            const numbers = (value: string) => value.slice(colon + 1).replaceAll("(", " ").replaceAll(")", " ").split(" ").filter(Boolean).map(Number);
            const values = numbers(actual[i]!);
            expect(values).toHaveLength(numbers(line).length);
            numbers(line).forEach((value, j) => expect(Math.abs(values[j]! - value)).toBeLessThanOrEqual(Math.max(1e-9, Math.abs(value) * 1e-5)));
        }
    };
    for (const moments of [[], ["-moments"]]) {
        const args = [...moments, "-verbose", "/input.png"];
        const files = new Map([["/input.png", bytes]]);
        verify(runIdentifyCliSync(args, files).stdout);
        const metrics = ["-format", "%[min]|%[max]|%[mean]|%[median]", "/input.png"];
        if (expectedMetrics) expect(runIdentifyCliSync(metrics, files).stdout).toBe(expectedMetrics);
        for (const input of [new Map([["/input.png", bytes]]), { filesystem: fs, cwd: "/" }]) {
            const result = await runIdentifyCli(args, input);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            verify(result.stdout);
            if (expectedMetrics) expect((await runIdentifyCli(metrics, input)).stdout).toBe(expectedMetrics);
            const formatted = await runIdentifyCli(["-format", "%[entropy]", "/input.png"], input);
            expect(formatted).toMatchObject({ exitCode: 0, stderr: "" });
            expect(statistics.trimEnd().split("\n").at(-1)?.trim()).toBe(`entropy: ${formatted.stdout}`);
            const inline = await runMagickCli(["/input.png", "-verbose", "-identify", "null:"], input);
            expect(inline).toMatchObject({ exitCode: 0, stderr: "" });
            verify(inline.stdout);
        }
        const argumentValues = createCommandArguments(["identify", ...args]);
        let stdout = "";
        const result = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
        expect(result.exitCode).toBe(0);
        verify(stdout);
    }
    expect(await readFuseFile(fs, "/input.png")).toEqual(new Uint8Array(bytes));
});

it("honors verbose precision without changing formatted or ordinary identify output", async () => {
    const bytes = Buffer.from(fixtures[0]!.png, "base64"), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    for (const input of [new Map([["/input.png", bytes]]), { filesystem: fs, cwd: "/" }]) {
        expect((await runIdentifyCli(["-precision", "3", "-verbose", "/input.png"], input)).stdout).toContain("      mean: 4.61e+03 (0.0703)\n");
        expect((await runIdentifyCli(["-verbose", "-format", "%w", "/input.png"], input)).stdout).toBe("2");
        expect((await runIdentifyCli(["/input.png"], input)).stdout).not.toContain("statistics:");
    }
});

// Native ImageMagick Q16-HDRI, float32 TIFF samples: -0.5, 0.25, 1.5, 2.
it.each([
    { shift: 0, median: "16383.8 (0.25)", formatted: "16383.8|0.25" },
    { shift: -4, median: "-245756 (-3.75)", formatted: "-245756|-3.75" },
    { shift: 4, median: "278524 (4.25)", formatted: "278524|4.25" }
])("preserves floating TIFF verbose statistics with shift $shift through every route", async ({ shift, median, formatted }) => {
    const bytes = Buffer.from("49492a00080000000a0000010400010000000400000001010400010000000100000002010300010000002000000003010300010000000100000006010300010000000100000011010400010000008600000015010300010000000100000016010400010000000100000017010400010000001000000053010300010000000300000000000000000000bf0000803e0000c03f00000040", "hex");
    for (let offset = 134; offset < bytes.length; offset += 4) bytes.writeFloatLE(bytes.readFloatLE(offset) + shift, offset);
    const files = new Map([["/input.tiff", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.tiff", bytes);
    const verify = (stdout: string) => {
        expect(stdout).toContain(`median: ${median}\n`);
        expect(stdout).toContain(`entropy: ${shift === 0 ? "0.946395" : "0"}\n`);
        if (shift === 0) for (const line of ["min: -32767.5  (-0.5)", "max: 131070 (2)", "mean: 53247.2 (0.8125)", "standard deviation: 74930.7 (1.14337)", "kurtosis: -2.22768", "skewness: -0.0735011"]) expect(stdout).toContain(line);
    };
    const args = ["-verbose", "/input.tiff"];
    verify(runIdentifyCliSync(args, files).stdout);
    for (const input of [files, { filesystem: fs, cwd: "/" }]) {
        const result = await runIdentifyCli(args, input);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        verify(result.stdout);
        expect((await runIdentifyCli(["-format", "%[median]|%[fx:median]", "/input.tiff"], input)).stdout).toBe(formatted);
        if (shift === 0) expect((await runIdentifyCli(["-format", "%[min] %[max] %[mean]", "/input.tiff"], input)).stdout).toBe("-32767.5 131070 53247.2");
        verify((await runMagickCli(["/input.tiff", "-verbose", "-identify", "null:"], input)).stdout);
    }
    const argumentValues = createCommandArguments(["identify", ...args]);
    let stdout = "";
    const result = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0);
    verify(stdout);
});

for (const name of ["inherited-float-format-gray8", "gray8-without-float-format"]) it.each([
    { operation: "Add", value: "0", max: "255 (1)", mean: "133.875 (0.525001)", median: "137 (0.537255)", deviation: "68.9985 (0.270582)" },
    { operation: "Divide", value: "2", max: "127.5 (0.5)", mean: "66.9377 (0.262501)", median: "68.5 (0.268627)", deviation: "34.4992 (0.135291)" }
])(`${name} keeps integer PNG statistics units after $operation $value through every route`, async ({ operation, value, max, mean, median, deviation }) => {
    const bytes = Buffer.from(fixtures.find(fixture => fixture.name === name)!.png, "base64");
    const files = new Map([["/input.png", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const args = ["/input.png", "-evaluate", operation, value, "-verbose", "info:"];
    const verify = (stdout: string) => {
        for (const line of [`max: ${max}`, `mean: ${mean}`, `median: ${median}`, `standard deviation: ${deviation}`]) expect(stdout).toContain(line);
    };
    const sync = runMagickCliSync(args, files);
    expect(sync).toMatchObject({ exitCode: 0, stderr: "" });
    verify(sync.stdout);
    for (const input of [files, { filesystem: fs, cwd: "/" }]) {
        const result = await runMagickCli(args, input);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        verify(result.stdout);
    }
    const argumentValues = createCommandArguments(args);
    let stdout = "";
    const result = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0);
    verify(stdout);
});

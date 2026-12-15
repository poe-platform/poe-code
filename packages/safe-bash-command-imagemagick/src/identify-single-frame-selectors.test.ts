import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Single-frame fixtures and complete outputs recorded with ImageMagick 7.1.2-35 and -37.
const fixtures = [
    {
        format: "png",
        width: 3,
        height: 2,
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAHElEQVR4nGNgSDzkvoKz730Ag3bP26LLJjulqgFPOwhUL3E3xQAAAABJRU5ErkJggg=="
    },
    {
        format: "ico",
        width: 8,
        height: 6,
        base64: "AAABAAEACAYAAAEAIAAAAQAAFgAAACgAAAAIAAAADAAAAAEAIAAAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    },
    {
        format: "mng",
        width: 3,
        height: 2,
        base64: "ik1ORw0KGgoAAAAcTUhEUgAAAAMAAAACAAAD6AAAAAEAAAABAAAAAAAAAAB2A7SWAAAACkZSQU0BAAIAAAAAAAAK+j5tkAAAAA1JSERSAAAAAwAAAAIIBgAAAJ10ZhoAAAAQSURBVHicY2AISPkPx8gcAHtxCjMZy6caAAAAAElFTkSuQmCCAAAAAE1FTkQhIPfV"
    },
    {
        format: "gif",
        width: 32,
        height: 32,
        base64: "R0lGODlhIAAgAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIBwAAACwAAAAAIAAgAEAINQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJUmRAADs="
    }
];

describe.each(["sync", "buffered", "retained"] as const)("single-frame identify selectors (%s)", mode => {
    for (const fixture of fixtures) for (const ping of [false, true]) {
        it.each(["", "[0]", "[1]", "[0,0]"])(`${fixture.format}, ping=${ping}: %s returns the lone image`, async selector => {
            const bytes = new Uint8Array(Buffer.from(fixture.base64, "base64")), original = bytes.slice();
            const path = `/input.${fixture.format}`, files = new Map([[path, bytes]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, path, bytes);
            const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
            const args = [...(ping ? ["-ping"] : []), "-format", "%s %n %w %h\\n", path + selector];
            const result = mode === "sync" ? runIdentifyCliSync(args, files)
                : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
            expect(result).toEqual({ exitCode: 0, stdout: `0 1 ${fixture.width} ${fixture.height}\n`, stderr: "" });
            expect(release.mock.calls.length).toBe(open.mock.calls.length);
            expect(bytes).toEqual(original);
            expect(await readFuseFile(fs, path)).toEqual(original);
        });
    }

    it("rejects malformed selection before bypassing a lone image", async () => {
        const bytes = Buffer.from(fixtures[0]!.base64, "base64"), files = new Map([["/input.png", bytes]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", bytes);
        const args = ["-ping", "-format", "%s/%n;", "/input.png[1 2]", "/input.png"];
        const result = mode === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 1, stdout: "0/1;" });
        expect(result.stderr).toContain("invalid image index '1 2'");
    });

    it("keeps per-input numbering, format changes and later operands", async () => {
        const fs = createMemoryFuseFileSystem(), files = new Map<string, Uint8Array>();
        onTestFinished(() => fs.destroy());
        for (const fixture of fixtures) {
            const path = `/input.${fixture.format}`, bytes = Buffer.from(fixture.base64, "base64");
            files.set(path, bytes);
            await writeFuseFile(fs, path, bytes);
        }
        const args = ["-ping", "-format", "%s/%n;", "/input.png[0,0]", "/input.ico[1]",
            "-format", "%wx%h:%s/%n;", "/input.mng[1]", "/input.gif[0,0]", "/input.png"];
        const result = mode === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stdout: "0/1;0/1;3x2:0/1;32x32:0/1;3x2:0/1;", stderr: "" });
    });
});

it.each([createIdentifyCommand(), createMagickCommand()])("preserves single-frame selection through $name", async command => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const inputs: string[] = [];
    for (const fixture of fixtures) {
        const path = `/input.${fixture.format}`;
        await writeFuseFile(fs, path, Buffer.from(fixture.base64, "base64"));
        inputs.push(path + "[1]", path + "[0,0]");
    }
    const argumentValues = createCommandArguments([...(command.name === "magick" ? ["identify"] : []), "-ping", "-format", "%s %n %w %h\\n", ...inputs]);
    let stdout = "", stderr = "";
    const result = await command.execute({
        command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stderr: "",
        stdout: fixtures.map(fixture => `0 1 ${fixture.width} ${fixture.height}\n`.repeat(2)).join("") });
});

it.each(fixtures)("closes the single-frame $format input on output cancellation", async fixture => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel identify");
    onTestFinished(() => fs.destroy());
    const path = `/input.${fixture.format}`, bytes = new Uint8Array(Buffer.from(fixture.base64, "base64"));
    await writeFuseFile(fs, path, bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    await expect(runIdentifyCli(["-ping", "-format", "%s/%n;", path + "[0,0]", path], {
        filesystem: fs, cwd: "/", stdout: { async write() { controller.abort(reason); } }
    }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalled();
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    expect(await readFuseFile(fs, path)).toEqual(bytes);
});

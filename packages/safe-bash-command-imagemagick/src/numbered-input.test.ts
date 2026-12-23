import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createIdentifyCommand, runConvertCli, runIdentifyCli } from "./index.js";

const colors = [[255, 0, 32], [16, 238, 64], [32, 64, 255]];

for (const retained of [false, true]) {
    it.each(["png", "jpeg", "ppm"] as const)(`expands numbered %s inputs in order (retained=${retained})`, async format => {
        const files = new Map(colors.map((color, index) => [`/frame-0${index}.${format}`, encodeImage({
            width: 2, height: 2, format: "png", density: 72, channels: 3, hasAlpha: false, space: "srgb", depth: "uchar",
            data: Uint8Array.from(Array.from({ length: 4 }, () => [...color, 255]).flat())
        }, { format }).data]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const input = retained ? { filesystem: fs, cwd: "/" } : files;
        const pattern = `/frame-%02d.${format}[0-2]`;
        const paths = [...files.keys()];
        // Recorded ImageMagick 7.1.2-35 metadata for three opaque 2x2 inputs.
        expect(await runIdentifyCli(["-format", "%s:%w:%h:%n;", pattern], input))
            .toEqual({ exitCode: 0, stdout: "0:2:2:3;1:2:2:3;2:2:2:3;", stderr: "" });
        expect(await runConvertCli([pattern, "-format", "%s:%w:%h:%n;", "info:"], input))
            .toMatchObject({ exitCode: 0, stdout: "0:2:2:3;1:2:2:3;2:2:2:3;", stderr: "" });
        expect(await runConvertCli([pattern, "-depth", "8", "RGB:/out.raw"], input))
            .toMatchObject({ exitCode: 0, stderr: "" });
        expect(await runConvertCli([...paths, "-depth", "8", "RGB:/explicit.raw"], input))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        const explicit = retained ? await readFuseFile(fs, "/explicit.raw") : files.get("/explicit.raw")!;
        expect(output).toEqual(explicit);
        expect(output.length).toBe(36);
        if (format !== "jpeg") expect([...output]).toEqual(colors.flatMap(color => Array.from({ length: 4 }, () => color).flat()));
        expect(await runConvertCli([`/frame-02.${format}`, `/frame-00.${format}`, `/frame-01.${format}`, "-depth", "8", "RGB:/reverse.raw"], input))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const reverse = retained ? await readFuseFile(fs, "/reverse.raw") : files.get("/reverse.raw")!;
        expect([...reverse]).toEqual([...output.slice(24), ...output.slice(0, 24)]);
    });
}

it.each([runConvertCli, runIdentifyCli])("rejects excessive numbered input work before opening files", async run => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const open = vi.spyOn(fs, "open");
    for (const pattern of ["/frame-%02d.png[0-9007199254740991]", "/frame-%999999999d.png[0-2]", "/frame-%4096d.png[0-65535]"]) {
        const result = await run(run === runConvertCli ? [pattern, "null:"] : [pattern], { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
        expect(open).not.toHaveBeenCalled();
    }
});

it.each([runConvertCli, runIdentifyCli])("admits the whole numbered range against list-length before reads", async run => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const open = vi.spyOn(fs, "open");
    const args = ["-limit", "list-length", "2", "/frame-%02d.png[0-2]"];
    const result = await run(run === runConvertCli ? [...args, "null:"] : args, { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.stderr).toContain("list-length resource limit exceeded");
    expect(open).not.toHaveBeenCalled();
});

it("keeps range order, scene numbers, escaped percents, and literal filenames", async () => {
    const ppm = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
    const files = new Map([["/frame-02.ppm", ppm], ["/frame-03.ppm", ppm], ["/literal-%02d.ppm", ppm], ["/percent%-02.ppm", ppm]]);
    expect(await runIdentifyCli(["-format", "%s:%n;", "/frame-%02d.ppm[3-2]"], files))
        .toEqual({ exitCode: 0, stdout: "3:2;2:2;", stderr: "" });
    expect(await runConvertCli(["--", "/frame-%02d.ppm[2-3]", "-format", "%s:%n;", "info:"], files))
        .toMatchObject({ exitCode: 0, stdout: "2:2;3:2;", stderr: "" });
    for (const path of ["/literal-%02d.ppm", "/percent%%-%02d.ppm[2]"]) {
        expect(await runIdentifyCli(["-format", "%w:%h;", path], files))
            .toEqual({ exitCode: 0, stdout: "1:1;", stderr: "" });
    }
});

it.each([createConvertCommand, createIdentifyCommand])("preserves owner cancellation during numbered input reads", async create => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/frame-00.png", new Uint8Array([1]));
    const controller = new AbortController();
    const reason = new Error("numbered input cancelled");
    const open = vi.spyOn(fs, "open").mockImplementation(async () => { controller.abort(reason); throw reason; });
    const command = create();
    const argv = ["/frame-%02d.png[0-2]", ...(create === createConvertCommand ? ["null:"] : [])];
    const args = createCommandArguments(argv);
    await expect(command.execute({
        command: command.name, args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
    })).rejects.toBe(reason);
    expect(open).toHaveBeenCalledTimes(1);
});

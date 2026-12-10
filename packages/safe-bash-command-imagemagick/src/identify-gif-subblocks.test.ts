import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runConvertCli, runConvertCliSync } from "./index.js";

// Pillow no_palette_with_background.gif, with byte-exact truncation controls.
const original = Buffer.from("4749463837610100010080ff000000000101012c000000000100010000080400010404002c000000000100010000080400010404003b", "hex");
const fixtures = [
    { name: "original", bytes: original, frames: 2, corrupt: false },
    { name: "single", bytes: Buffer.concat([original.subarray(0, 36), Buffer.from([59])]), frames: 1, corrupt: false },
    { name: "empty raster", bytes: Buffer.concat([original.subarray(0, 47), Buffer.from([0, 59])]), frames: 2, corrupt: false },
    { name: "missing subblock", bytes: original.subarray(0, 47), frames: 2, corrupt: true },
    { name: "short subblock", bytes: original.subarray(0, 50), frames: 2, corrupt: true }
];
for (const route of ["sync", "map", "sdk", "identify", "magick"] as const)
for (const options of [[], ["-ping"], ["-format", "%n|%w|%h\n"], ["-verbose"]])
for (const selector of options.length > 0 && options[0] !== "-ping" ? [""] : ["", "[0]", "[1]", "[0-1]"])
it.each(fixtures.filter(fixture => fixture.frames === 2 || selector === "" || selector === "[0]"))(`checks GIF subblocks (${route}, ${options}, ${selector}): $name`, async ({ name, bytes, frames, corrupt }) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map([["/movie.gif", bytes]]);
        await writeFuseFile(filesystem, "/movie.gif", bytes);
        const args = [...options, `/movie.gif${selector}`];
        let result;
        if (route === "identify" || route === "magick") {
            const command = route === "identify" ? createIdentifyCommand() : createMagickCommand();
            const argumentValues = createCommandArguments(route === "magick" ? ["identify", ...args] : args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            result = { ...status, stdout, stderr };
        } else result = route === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
        const decode = options[0] === "-format" || options[0] === "-verbose";
        const invalid = corrupt && !selector || decode && name === "empty raster";
        expect(result.exitCode).toBe(invalid ? 1 : 0);
        if (invalid) expect(result.stderr).toContain(corrupt ? "Corrupt GIF image data" : "GIF");
        else {
            expect(result.stderr).toBe("");
            if (!decode) expect(result.stdout.trim().split("\n")).toHaveLength(selector === "[0]" || selector === "[1]" ? 1 : frames);
            if (!decode) expect(result.stdout).toContain("GIF 1x1");
        }
});

for (const route of ["sync", "map", "sdk", "command"] as const)
it.each(fixtures.filter(fixture => fixture.corrupt))(`preserves conversion files (${route}): $name`, async ({ bytes }) => {
    const keep = new TextEncoder().encode("keep destination");
    const files = new Map([["/movie.gif", bytes], ["/out.png", keep]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, contents] of files) await writeFuseFile(filesystem, path, contents);
    const args = ["/movie.gif", "/out.png"];
    const result = route === "sync" ? runConvertCliSync(args, files)
        : route === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        }) : await runConvertCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(files.get("/out.png")).toEqual(keep);
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(keep);
    expect(files.get("/movie.gif")).toEqual(bytes);
    expect(await readFuseFile(filesystem, "/movie.gif")).toEqual(new Uint8Array(bytes));
});

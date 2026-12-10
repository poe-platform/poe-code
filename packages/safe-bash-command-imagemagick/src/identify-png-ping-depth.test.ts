import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

import fixtures from "./identify-png-ping-depth-fixtures.json" with { type: "json" };

// Native ImageMagick controls: 3x1 opaque black, all legal PNG color types/depths.
for (const mode of ["buffered", "retained", "sync", "identify", "magick"])
it.each(fixtures)(`reports PNG depth without changing its header (${mode}): type=$color depth=$depth`, async ({ base64, depth, color, full, ping }) => {
    const path = "/in.png", bytes = Buffer.from(base64, "base64"), original = Buffer.from(bytes);
    expect(bytes[24]).toBe(depth);
    expect(bytes[25]).toBe(color);
    const files = new Map([[path, bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, path, bytes);
    const args = ["-format", "%z|%[png:IHDR.bit-depth-orig]|%[bit-depth];", path, "-ping", path, "+ping", path];
    let result;
    if (mode === "sync") result = runIdentifyCliSync(args, files);
    else if (mode === "buffered" || mode === "retained") result = await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    else {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments([...(mode === "magick" ? ["identify"] : []), ...args]);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    }
    const precision = color === 0 && depth < 16 ? depth : 1;
    expect(result).toEqual({ exitCode: 0, stdout: `${full}|${precision};${ping}|${precision};${full}|${precision};`, stderr: "" });
    expect(files.get(path)).toEqual(original);
    expect(new Uint8Array(await readFuseFile(fs, path))).toEqual(new Uint8Array(original));
});

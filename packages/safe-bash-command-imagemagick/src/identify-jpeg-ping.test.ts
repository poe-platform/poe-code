import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-jpeg-ping-fixtures.json" with { type: "json" };

// ImageMagick www/image/logo.jpg at a2f899788762a57a6a1ff8855c822ce373eb2348
// and its grayscale derivative. Expected statistics: ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["magick", "identify", "buffered", "retained", "sync"] as const)
for (const options of [["-ping"], [], ["-ping", "+ping"]])
it.each(fixtures)(`${mode} JPEG statistics ${options}: $name`, async ({ base64, ping, full }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.jpg", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = [...options, "-format", "%k|%[colors]|%[mean]|%[min]|%[max]|%[standard-deviation]|%[entropy]", path];
    let result;
    if (mode === "magick" || mode === "identify") {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runMagickCliSync(["identify", ...args], files)
        : await runMagickCli(["identify", ...args], mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: options.length === 1 ? ping : full });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
    expect((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "input.jpg", type: "file" }]);
    expect([...files.keys()]).toEqual([path]);
});

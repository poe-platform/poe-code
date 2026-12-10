import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-png-ping-stats-fixtures.json" with { type: "json" };

// ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e:
// libpng/contrib/testpngs/gray-16-1.8-tRNS.png and its native -depth 8 output.
// Statistics verified with ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const { options, ping } of [
    { options: ["-ping"], ping: true },
    { options: ["+ping", "-ping"], ping: true },
    { options: [], ping: false },
    { options: ["+ping"], ping: false },
    { options: ["-ping", "+ping"], ping: false },
    { options: ["-ping", "-verbose"], ping: false }
])
it.each(fixtures)(`${mode} PNG statistics ${options}: $depth-bit`, async ({ depth, base64 }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.png", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = ["identify", ...options, "-format", "%k|%[mean]|%[min]|%[max]|%[type]|%[gamma]", path];
    let result;
    if (mode === "command") {
        const command = createMagickCommand(), argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
        `${ping ? "1|0|0|0" : `${2 ** depth}|32767.5|0|65535`}|Grayscale|0.65909` });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

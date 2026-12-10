import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-png-ping-palette-fixtures.json" with { type: "json" };
import colorFixtures from "./identify-png-ping-color-fixtures.json" with { type: "json" };

// PDFium a84323421e94f484faca52dd9d027934eba42ab8, testing/resources/pixel/
// bug_1072440_expected_skia.pdf.0.png with partial, binary, and opaque tRNS tables.
// Original SHA256: 7d9796aa248dd24de461a67295971234a3eea0fdc0dff9346c985446ce628684.
// Expected properties from ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const { options, ping } of [
    { options: ["-ping"], ping: true },
    { options: ["+ping", "-ping"], ping: true },
    { options: [], ping: false },
    { options: ["+ping"], ping: false },
    { options: ["-ping", "+ping"], ping: false },
    { options: ["-ping", "-verbose"], ping: false }
])
it.each([...fixtures, {
    // The existing opaque WPT palette must retain PseudoClass during ping.
    name: "palette-without-transparency",
    base64: colorFixtures.find(fixture => fixture.name === "palette")!.base64,
    full: "PseudoClass sRGB |Palette|53|60868.8|0|65535|8|True",
    ping: "PseudoClass sRGB |Palette|0|0|1.79769e+308|-1.79769e+308|8|True"
}])(`${mode} indexed PNG transparency metadata ${options}: $name`, async ({ base64, full, ping: metadata }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.png", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = ["identify", ...options, "-format", "%r|%[type]|%k|%[mean]|%[min]|%[max]|%[bit-depth]|%[opaque]", path];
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
        ping ? metadata : full });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

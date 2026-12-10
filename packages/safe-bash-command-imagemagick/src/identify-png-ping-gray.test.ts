import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-png-ping-gray-fixtures.json" with { type: "json" };

// PDFium a84323421e94f484faca52dd9d027934eba42ab8, testing/resources/pixel/
// bug_909762_expected_skia_linux.pdf.0.png and grayscale derivatives, all without bKGD.
// Original SHA256: 9c6fe27f2f905b82874c564b65f923e4626d89c3d814d0fb2d3d02740928830d.
// White/black tRNS keys are inserted after IHDR, leaving IDAT unchanged.
// Expected properties from ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const format of ["%r|%[type]|%k|%[mean]|%[min]|%[max]|%z|%[bit-depth]|%[opaque]", "%[bit-depth]", "%[bit-depth]|%z"])
for (const { options, ping } of [
    { options: ["-ping"], ping: true },
    { options: [], ping: false },
    { options: ["+ping"], ping: false },
    { options: ["-ping", "+ping"], ping: false }
])
it.each(fixtures)(`${mode} grayscale PNG depth ${options}, ${format}: $name`, async ({ base64, full, ping: metadata }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.png", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = ["identify", ...options, "-format", format, path];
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
    const expected = ping ? metadata : full, properties = expected.split("|");
    const stdout = format === "%[bit-depth]" ? properties[7]
        : format === "%[bit-depth]|%z" ? `${properties[7]}|${properties[6]}` : expected;
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

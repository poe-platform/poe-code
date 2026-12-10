import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-palette-channels-fixtures.json" with { type: "json" };

// PDFium a84323421e94f484faca52dd9d027934eba42ab8,
// testing/resources/pixel/bug_40721524_expected.pdf.0.png and lossless derivatives.
// Original SHA256: ab5eaf3e60d644bca875c13f7a903de9bad208e8c1585223fa05ff71ce39718c.
// Expected storage class/channels from ImageMagick 7.1.2-32 Q16-HDRI.

for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const options of [[], ["-ping"], ["+ping"], ["-ping", "+ping"]])
for (const formatted of [false, true])
it.each(fixtures)(`${mode} palette channels and summary ${options}, formatted=${formatted}: $name`, async ({ base64, alpha, palette }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.png", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = [...options, ...(formatted ? ["-format", "%r|%[channels]|%[type]"] : []), path];
    let result;
    if (mode === "command") {
        const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    const ping = options.at(-1) === "-ping" || (!formatted && options.length === 0);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    if (formatted) expect(result.stdout).toBe(alpha
        ? ping ? "DirectClass sRGB Alpha|srgba 4.0|TrueColorAlpha" : "PseudoClass sRGB Alpha|srgba 5.0|PaletteAlpha"
        : palette ? "PseudoClass sRGB |srgb  4.0|Palette" : `DirectClass sRGB |srgb  3.0|${ping ? "TrueColor" : "Palette"}`);
    else expect(result.stdout.includes(" 10c ")).toBe(palette && (!alpha || !ping));
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

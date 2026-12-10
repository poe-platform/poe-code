import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-full-summary-fixtures.json" with { type: "json" };
import depthFixtures from "./identify-png-full-depth-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI summaries for identical gray pixels encoded as
// RGB, indexed, gray8 and gray16 PNGs, with and without ancillary chunks.
// Depth fixtures: PDFium bug_40721524_expected.pdf.0.png at
// a84323421e94f484faca52dd9d027934eba42ab8 and alpha/indexed8/RGB8 derivatives.
// Expected summaries from ImageMagick 7.1.2-32 Q16-HDRI.
for (const route of ["sync", "buffered", "retained", "command"] as const)
for (const { name, base64, cases, formattedType } of [
    ...fixtures.map(fixture => ({ ...fixture, formattedType: "Grayscale" })), ...depthFixtures
])
it.each(cases)(`preserves PNG source type and storage class (${route}, ${name}): $options $suffix`, async ({ options, suffix, summary }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), path = `/${name}`;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([[path, bytes]]);
    await writeFuseFile(fs, path, bytes);
    for (const formatted of options.at(-1) === "+ping" ? [false, true] : [false]) {
        const args = [...options, ...(formatted ? ["-format", "%[type]"] : []), path + suffix];
        let result;
        if (route === "sync") result = runIdentifyCliSync(args, files);
        else if (route !== "command") result = await runIdentifyCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
        else {
            const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            result = { ...status, stdout, stderr };
        }
        if (!formatted) expect(result).toEqual({ exitCode: 0, stdout: `${path}${suffix} ${summary} 0.000u 0:00.000\n`, stderr: "" });
        else expect(result).toEqual({ exitCode: 0, stdout: formattedType, stderr: "" });
    }
    expect(files.get(path)).toEqual(bytes);
    expect(await readFuseFile(fs, path)).toEqual(bytes);
});

import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-full-summary-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI summaries for identical gray pixels encoded as
// RGB, indexed, gray8 and gray16 PNGs, with and without ancillary chunks.
for (const route of ["sync", "buffered", "retained", "command"] as const)
for (const { name, base64, cases } of fixtures)
it.each(cases)(`preserves PNG source type and storage class (${route}, ${name}): $options $suffix`, async ({ options, suffix, summary }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), path = `/${name}`;
    const fs = new MemoryFileSystem(), files = new Map([[path, bytes]]);
    await fs.writeFile(path, bytes);
    for (const formatted of options.includes("+ping") ? [false, true] : [false]) {
        const args = [...options, ...(formatted ? ["-format", "%[type]"] : []), path + suffix];
        let result;
        if (route === "sync") result = runIdentifyCliSync(args, files);
        else if (route !== "command") result = await runIdentifyCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
        else {
            const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            result = { ...status, stdout, stderr };
        }
        if (!formatted) expect(result).toEqual({ exitCode: 0, stdout: `${path}${suffix} ${summary} 0.000u 0:00.000\n`, stderr: "" });
        else expect(result).toEqual({ exitCode: 0, stdout: "Grayscale", stderr: "" });
    }
    expect(files.get(path)).toEqual(bytes);
    expect(await fs.readFile(path)).toEqual(bytes);
});

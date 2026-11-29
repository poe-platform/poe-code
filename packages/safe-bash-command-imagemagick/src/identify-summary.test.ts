import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-summary-fixtures.json" with { type: "json" };

// Summary columns verified against ImageMagick 7.1.2 Q16-HDRI on these bytes.
for (const route of ["sync", "map", "sdk", "identify", "magick"] as const) {
    it.each(fixtures)(`preserves default identify type and palette columns (${route}): $name`, async ({ name, base64, summary, selector }) => {
        const bytes = Buffer.from(base64, "base64"), path = `/${name}`;
        const filesystem = new MemoryFileSystem(), files = new Map([[path, bytes]]);
        await filesystem.writeFile(path, bytes);
        const lines = summary.split("\n");
        const stdout = lines.map((line, index) => `${path}${selector}${lines.length > 1 ? `[${index}]` : ""} ${line} 0.000u 0:00.000\n`).join("");
        for (const args of [[path + selector], ["-ping", path + selector]]) {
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
            } else result = route === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, route === "map" ? files : { filesystem, cwd: "/" });
            expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
        }
    });
}

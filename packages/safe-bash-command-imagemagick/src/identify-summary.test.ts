import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-summary-fixtures.json" with { type: "json" };

// Summary columns verified against ImageMagick 7.1.2 Q16-HDRI on these bytes.
// linear-rgb.png: LibreOffice vcl/qa/cppunit/png/data/basn2c08.png at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; rgb-* controls vary its PNG color chunks.
for (const route of ["sync", "map", "sdk", "identify", "magick", "magick-sync", "magick-map", "magick-sdk"] as const) {
    it.each(fixtures)(`preserves default identify type and palette columns (${route}): $name`, async ({ name, base64, summary, selector }) => {
        const bytes = Buffer.from(base64, "base64"), path = `/${name}`;
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map([[path, bytes]]);
        await writeFuseFile(filesystem, path, bytes);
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
            } else if (route === "magick-sync") result = runMagickCliSync(["identify", ...args], files);
            else if (route === "magick-map" || route === "magick-sdk") result = await runMagickCli(["identify", ...args], route === "magick-map" ? files : { filesystem:filesystem, cwd: "/" });
            else result = route === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
            expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
        }
    });
}

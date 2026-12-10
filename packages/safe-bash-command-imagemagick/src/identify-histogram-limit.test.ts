import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const route of ["sync", "map", "sdk", "command"]) {
    for (const kind of ["rgb", "gray16", "alpha16"]) {
        it.each([1024, 1025])(`limits verbose histograms by unique colors (${route}, ${kind}, %i)`, async count => {
            // Repeat every color: the cutoff counts colors, not pixels or rounded 8-bit samples.
            const samples = new Uint16Array(count * 2 * 4);
            for (let pixel = 0; pixel < count * 2; pixel++) {
                const color = pixel % count;
                samples.set(kind === "gray16" ? [color, color, color, 65535]
                    : kind === "alpha16" ? [65535, 0, 0, color]
                    : [(color % 256) * 257, Math.floor(color / 256) * 257, 0, 65535], pixel * 4);
            }
            const bytes = encodeImage({ width: count * 2, height: 1, density: 72,
                depth: kind === "rgb" ? "uchar" : "ushort", hasAlpha: kind === "alpha16",
                channels: kind === "gray16" ? 1 : kind === "alpha16" ? 4 : 3,
                space: kind === "gray16" ? "b-w" : "srgb", format: "png",
                data: Uint8Array.from(samples, value => Math.round(value / 257)),
                ...(kind === "rgb" ? {} : { data16: samples })
            }, { format: "png" }).data;
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const files = new Map([["/colors.png", bytes]]);
            await writeFuseFile(filesystem, "/colors.png", bytes);
            const identify = async (args: string[]) => {
                if (route === "sync") return runIdentifyCliSync(args, files);
                if (route === "map") return runIdentifyCli(args, files);
                if (route === "sdk") return runIdentifyCli(args, { filesystem:filesystem, cwd: "/" });
                const argumentValues = createCommandArguments(["identify", ...args]);
                let stdout = "", stderr = "";
                const status = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues,
                    fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
                return { ...status, stdout, stderr };
            };
            const result = await identify(["-verbose", "/colors.png"]);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const lines = result.stdout.split("\n");
            expect(lines.includes(`  Colors: ${count}`)).toBe(count === 1024);
            expect(lines.includes("  Histogram:")).toBe(count === 1024);
            expect(lines.filter(line => line.trimStart().startsWith("2: (")).length).toBe(count === 1024 ? count : 0);
            expect(await identify(["-verbose", "-format", "%k", "/colors.png"])).toMatchObject({ exitCode: 0, stderr: "", stdout: String(count) });
            if (route === "sdk" && kind === "rgb" && count === 1025) {
                const histogram = await runConvertCli(["/colors.png", "-format", "%c", "histogram:info:"], { filesystem:filesystem, cwd: "/" });
                expect(histogram).toMatchObject({ exitCode: 0, stderr: "" });
                expect(histogram.stdout.trimEnd().split("\n")).toHaveLength(count);
            }
            expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["colors.png"]);
        });
    }
}

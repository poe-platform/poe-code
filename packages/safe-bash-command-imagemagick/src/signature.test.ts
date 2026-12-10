import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { encodeImage } from "@poe-code/image-ast/portable";
import { onTestFinished, expect, it } from "vitest";

import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./signature-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2 Q16-HDRI PNGs and pixel signatures. Plain/tagged
// differ only in comment/page metadata; changed differs by one red pixel.
for (const mode of ["buffered", "retained", "sync", "command"] as const)
for (const output of ["identify", "info"] as const)
it.each(fixtures)(`${mode} ${output}: expands native pixel signatures for $name`, async ({ png, signature }) => {
    const input = Buffer.from(png, "base64");
    const files = new Map([["/in.png", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (mode === "retained" || mode === "command") await writeFuseFile(filesystem, "/in.png", input);
    const format = "%#|%[signature]|%[SIGNATURE]|%%#|%%[signature]";
    const args = output === "identify" ? ["identify", "-format", format, "/in.png"] : ["/in.png", "-format", format, "info:"];
    if (mode === "command") {
        const command = createMagickCommand(), argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const decoder = new TextDecoder();
        const result = await command.execute({ command: command.name, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
            stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } }
        } as CommandContext);
        expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stderr: "", stdout: `${signature}|${signature}|${signature}|%#|%[signature]` });
        return;
    }
    const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: `${signature}|${signature}|${signature}|%#|%[signature]` });
});

it("hashes retained 16-bit images across storage pages", async () => {
    const data16 = Uint16Array.from({ length: 4097 * 4 }, (_, index) => (index * 17) % 65536);
    const bytes = encodeImage({ width: 4097, height: 1, depth: "ushort", density: 72,
        hasAlpha: true, channels: 4, space: "srgb", format: "png", data16,
        data: Uint8Array.from(data16, value => Math.round(value / 257))
    }, { format: "png" }).data;
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", bytes);
    const args = ["identify", "-format", "%#", "/input.png"];
    const expected = runMagickCliSync(args, new Map([["/input.png", bytes]]));
    expect(expected).toMatchObject({ exitCode: 0, stderr: "" });
    expect(expected.stdout).toHaveLength(64);
    expect(await runMagickCli(args, { filesystem:filesystem, cwd: "/" })).toEqual(expected);
});

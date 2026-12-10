import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import colors from "./named-colors-fixtures.json" with { type: "json" };

// All 673 distinct names sampled with ImageMagick 7.1.2-35 Q16-HDRI:
// magick xc:<name> -depth 8 rgba:-, for every name in magick -list color.
for (const mode of ["sync", "buffered", "retained"] as const) {
    it.each(Object.entries(colors))(`${mode}: reads native RGBA samples for xc:%s`, async (color, expected) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = [`xc:${color}`, "-depth", "8", "rgba:out"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("out")!;
        expect(Array.from(output)).toEqual(expected);
    });
}

it.each([
    { args: ["xc:dOdGeRbLuE3"], expected: [24, 116, 205, 255] },
    { args: ["canvas:LightBlue2"], expected: [178, 223, 238, 255] },
    { args: ["xc:white", "-fill", "DodgerBlue3", "-colorize", "100"], expected: [24, 116, 205, 255] },
    { args: ["xc:white", "-fill", "VioletRed", "-draw", "point 0,0"], expected: [208, 32, 144, 255] },
    { args: ["xc:none", "-background", "SlateGray4", "-alpha", "remove"], expected: [108, 123, 139, 255] },
    { args: ["xc:white", "-bordercolor", "gold3", "-border", "1", "-crop", "1x1+0+0"], expected: [205, 173, 0, 255] },
    { args: ["xc:white", "-fx", "NavyBlue"], expected: [0, 0, 128, 255] },
    { args: ["xc:freeze"], expected: [0, 0, 0, 0] },
    { args: ["xc:matte"], expected: [0, 0, 0, 0] },
    { args: ["xc:opaque"], expected: [0, 0, 0, 255] },
])("accepts native color names through the public command: $args", async ({ args, expected }) => {
    const argumentValues = createCommandArguments([...args, "-depth", "8", "rgba:-"]);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: (fixtureFs1),
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(Array.from(Buffer.concat(chunks))).toEqual(expected);
});

it.each(["DodgerBlue5", "red0", "unknown-color"])("rejects %s without replacing the output", async color => {
    const sentinel = new TextEncoder().encode("keep");
    const files = new Map([["out", sentinel]]);
    const result = await runConvertCli([`xc:${color}`, "-depth", "8", "rgba:out"], files);
    expect(result.exitCode).toBe(1);
    expect(files.get("out")).toEqual(sentinel);
});

import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixture from "./identify-inline-palette-fixture.json" with { type: "json" };

// PDFium gray8 reference: 256 palette slots, 185 used shades.
// Summary suffixes and formatted properties verified with ImageMagick 7.1.2.
for (const route of ["sync", "map", "retained", "command"] as const)
for (const ping of [[], ["-ping"], ["+ping"]])
it.each([
    { selector: "", dimensions: "200x200", canvas: "200x200+0+0", colors: 185 },
    { selector: "[200x200]", dimensions: "200x200", canvas: "200x200+0+0", colors: 185 },
    { selector: "[90x70+40+35]", dimensions: "90x70", canvas: "200x200+40+35", colors: 113 },
    { selector: "[80x80]", dimensions: "80x80", canvas: "80x80+0+0", colors: 495 }
])(`keeps inline palette slots consistent with storage class (${route}, ${ping}): $selector`, async ({ selector, dimensions, canvas, colors }) => {
    const bytes = Buffer.from(fixture.base64, "base64"), path = "/input.png";
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map([[path, bytes]]);
    await writeFuseFile(filesystem, path, bytes);
    for (const formatted of [false, true]) {
        const args = [...ping, ...(formatted ? ["-format", "%r|%k|%[type]|%G|%wx%h"] : []), path + selector];
        let result;
        if (route === "command") {
            const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
                stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
            result = { ...status, stdout, stderr };
        } else result = route === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
        const transformed = ping[0] === "+ping" || formatted && ping[0] !== "-ping";
        const palette = !transformed || selector !== "[80x80]";
        const stdout = formatted
            ? `${palette ? "PseudoClass" : "DirectClass"} Gray |${ping[0] === "-ping" ? 1 : colors}|Grayscale|200x200|${transformed ? dimensions : "200x200"}`
            : `${transformed ? dimensions : "200x200"} ${transformed ? canvas : "200x200+0+0"} 8-bit Grayscale Gray${palette ? " 256c" : ""} 1188B 0.000u 0:00.000\n`;
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        if (formatted) expect(result.stdout).toBe(stdout);
        else expect(result.stdout.endsWith(stdout)).toBe(true);
    }
});

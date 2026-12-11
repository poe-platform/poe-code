import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: -size 3x2 xc:red -format '%wx%h' -depth 8
// -write txt:report.txt -negate rgb:end.raw (also +write).
const enumeration = "# ImageMagick pixel enumeration: 3,2,0,255,srgb\n" +
    "0,0: (255,0,0)  #FF0000  red\n" +
    "1,0: (255,0,0)  #FF0000  red\n" +
    "2,0: (255,0,0)  #FF0000  red\n" +
    "0,1: (255,0,0)  #FF0000  red\n" +
    "1,1: (255,0,0)  #FF0000  red\n" +
    "2,1: (255,0,0)  #FF0000  red\n";

    it.each(["-write", "+write"].flatMap(option =>
        ["txt:report.txt", "report.TXT", "txt:-"].map(output => ({ option, output }))
    ))(`writes pixel enumeration and continues processing: $option $output (sync)`, async ({ option, output }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:red", "-format", "%wx%h", "-depth", "8", option, output, "-negate", "rgb:end.raw"];

        const result = runConvertCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: output === "txt:-" ? enumeration : "", stderr: "" });

        const report = output === "report.TXT" ? output : "report.txt";
        expect([...files.keys()].sort())
            .toEqual(output === "txt:-" ? ["end.raw"] : ["end.raw", report]);
        if (output !== "txt:-") expect(new TextDecoder().decode(files.get(report))).toBe(enumeration);
        expect([...(files.get("end.raw")!)])
            .toEqual(Array.from({ length: 6 }, () => [0, 255, 255]).flat());
    });

it.each([false, true])("preserves sequence order, alpha, and the depth at the write retained=%s", async retained => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const input = retained ? { filesystem:filesystem, cwd: "/" } : files;
    const images = ["xc:#12345680", "xc:#abcdef40", "-depth", "16"];
    const expected = await runConvertCli([...images, "txt:-"], new Map());
    expect(expected.exitCode).toBe(0);
    expect(expected.stdout).toContain("1,1,0,65535,srgba");
    expect(await runConvertCli([...images, "-format", "%wx%h", "-write", "txt:report.txt", "-depth", "8", "-channel", "RGB", "-negate", "rgba:end.raw"], input))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, "/report.txt") : files.get("report.txt"))).toBe(expected.stdout);
    expect([...(retained ? await readFuseFile(filesystem, "/end.raw") : files.get("end.raw")!)])
        .toEqual([237, 203, 169, 128, 84, 50, 16, 64]);
});

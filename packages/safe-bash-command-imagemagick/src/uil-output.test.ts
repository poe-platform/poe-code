import { createMemoryFuseFileSystem, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI output.
const red = "/* UIL */\nvalue\n  __ct : color_table(\n    color('#FF0000FF',background) = ' ');\n  __icon : icon(color_table = __ct,\n    \"  \");\n";
const strip = "/* UIL */\nvalue\n  __ct : color_table(\n    color('#C2403BFF',background) = ' ',\n    color('#679079FF',foreground) = '.',\n    color('#B6CB3FFF',foreground) = 'X',\n    color('#453ABCFF',background) = 'o',\n    color('#BE3FCFFF',background) = 'O');\n  __icon : icon(color_table = __ct,\n    \" .XoO\");\n";
const ppm = Buffer.concat([Buffer.from("P6\n12 8\n255\n"), Uint8Array.from({ length: 288 }, (_, i) => (i * 53 + i * i * 7) % 256)]);

    it.each([
        { name: "red canvas", args: ["-size", "2x1", "xc:red", "uil:-"], expected: Buffer.from(red) },
        { name: "five-color strip", args: ["in.ppm", "+dither", "-colors", "5", "-unique-colors", "uil:-"], expected: Buffer.from(strip) },
        { name: "RGB control", args: ["in.ppm", "+dither", "-colors", "5", "-unique-colors", "-depth", "8", "rgb:-"], expected: Buffer.from("c2403b679079b6cb3f453abcbe3fcf", "hex") }
    ])(`emits $name on stdout (sync)`, async ({ args, expected }) => {
        const files = new Map([["in.ppm", ppm]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", ppm);

        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes ?? Buffer.from(result.stdout)).toString("hex")).toBe(expected.toString("hex"));
        expect(files.has("uil:-")).toBe(false);
        await expect(statFusePath(fs, "/uil:-")).rejects.toThrow();
    });

    it.each(["app-icon.uil", "UIL:app-icon.dat"])(`writes named UIL files and preserves intermediate images (sync, %s)`, async output => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "2x2", "xc:red", "-write", output, "-depth", "8", "rgb:-"];
        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("ff0000".repeat(4));
        const path = output.startsWith("UIL:") ? output.slice(4) : output;
        const bytes = files.get(path)!;
        expect(new TextDecoder().decode(bytes)).toBe(red.replaceAll("__", "app_icon_").replace('    "  ");', '    "  ",\n    "  ");'));
    });

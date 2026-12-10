import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const fonts = new Map(["DejaVuSans", "DejaVuSerif"].map(name => [name,
    new Uint8Array(readFileSync(new URL(`./fixtures/${name}.ttf`, import.meta.url)))]));
// Native ImageMagick 7.1.2-35 Q16-HDRI, checked-in DejaVu 2.37 fonts.
const cases = [
    { font: "DejaVuSans", text: "Hello", hash: "2dadcd4c160ec8c2da840474a5f190613f1b1d58e08fe8f9c6c3e137dad3a781" },
    { font: "DejaVuSans", text: "iiiii", hash: "6d0a38a6be4623d4306d72b5bd2280f44518096bcdfc36b0c91fe6cbf4db1dc7" },
    { font: "DejaVuSerif", text: "Hello", hash: "dabb3722eb1c542b1b23164e01be61ffdf1d35a982240396ff01dbcd3e36ef0a" },
    { font: "DejaVuSerif", text: "iiiii", hash: "0ecf2f3c9859c275e31e1a082ed60fcd783f5e50230dde8fbdc1d035e541f6ff" }
];

for (const mode of ["sync", "buffered", "command"] as const) {
    async function render(operation: string[], font: Uint8Array | undefined) {
        const argv = ["-size", "200x60", "xc:white", "-font", "font.ttf", "-pointsize", "24",
            ...operation, "-depth", "8", "rgb:out"];
        const original = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["out", original]]);
        if (font) files.set("font.ttf", font);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        for (const [path, bytes] of files) await writeFuseFile(fs, "/work/" + path, bytes);
        let stderr = "";
        const args = createCommandArguments(argv);
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : mode === "buffered" ? await runMagickCli(argv, files)
            : await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/work", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
        return { result, diagnostic: stderr || ("stderr" in result ? String(result.stderr) : ""),
            output: mode === "command" ? await readFuseFile(fs, "/work/out") : files.get("out")! };
    }

    it.each([
        { name: "undercolor", operation: ["-undercolor", "yellow", "-annotate", "+10+40", "Hello"], hash: "a5d0899ec6f5f8d2faf4bb1358aed6c90cd59798c2fc097157bba7814ae4d94c" },
        { name: "translucent undercolor", operation: ["-undercolor", "#ff000080", "-annotate", "+10+40", "Hello"], hash: "59ad3f80737079949d99b869e4295315d8621f480e8b92e65dfd730bc877154f" },
        { name: "density", operation: ["-density", "144", "-annotate", "+10+40", "Hello"], hash: "2e10e3eb18b4ac137c71ab484421fd4076a8fa36fd13e2d8be58d51f32af12ba" },
        { name: "clipping", operation: ["-annotate", "-4+12", "Hello"], hash: "2cc2291a7acf7975b7fc4de7c7e54c12c8e05cfa5772f5754ffd29f7fbd2171c" },
        { name: "center", operation: ["-gravity", "center", "-annotate", "+7-3", "Hello"], hash: "b5b75044cafd8f9e61065f8130269f7dba44f80747e19ab4a4f0fe6d7249f8cf" },
        { name: "southeast", operation: ["-gravity", "southeast", "-annotate", "+7+3", "Hello"], hash: "8484bd9a90a55555ff7d5c8d4b25c41df05af89e7cb62d7d75a706230c87eef2" },
        { name: "transparent fill", operation: ["-fill", "#ff000080", "-annotate", "+10+40", "Hello"], hash: "6d5a44fc249cb1e2d02ea3d3715bcb64d47ac61ce2c1395ef73114b06de4996a" },
        { name: "no antialias", operation: ["+antialias", "-annotate", "+10+40", "Hello"], hash: "513ae0bdd4c579cb10eb238ed0bd53003d96f6ae111cb407846f4ad9c1b915f1" },
        { name: "draw translate", operation: ["-draw", "translate 10,5 text 10,40 'Hello'"], hash: "f98de9bdb0125d2e96bc44ebb5040b245e4a61176b3b26898d1832d53f21bc85" },
        { name: "draw rotate", operation: ["-draw", "translate 20,30 rotate 15 text 0,0 'Hello'"], hash: "371e78dd9034e2ce0c4f159e9067df67ca130f3f96222f9918bc4c3bf2bd8f9a" },
        { name: "draw ordering", operation: ["-draw", "fill red path 'M 0,0 L 199,0 L 199,59 L 0,59 Z' fill black text 10,40 'Hello' fill blue rectangle 35,0 40,59"], hash: "e71faff53c123226a35ccd3976b61c87b408acbb46914c26a15cf3ff9d4fdf85" }
    ])(`${mode}: font rendering preserves $name`, async ({ operation, hash }) => {
        const { result, diagnostic, output } = await render(operation, fonts.get("DejaVuSans"));
        expect(result.exitCode, diagnostic).toBe(0);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });

    for (const operation of ["annotate", "draw"] as const) {
        const args = (text: string) => operation === "annotate" ? ["-annotate", "+10+40", text] : ["-draw", `text 10,40 '${text}'`];
        it(`${mode}: ${operation} retains the selected stroke around local-font glyphs`, async () => {
            const { result, diagnostic, output } = await render(["-stroke", "red", "-strokewidth", "1", ...args("Hello")], fonts.get("DejaVuSans"));
            expect(result.exitCode, diagnostic).toBe(0);
            let red = 0, black = 0;
            for (let i = 0; i < output.length; i += 3) {
                if (output[i]! > output[i + 1]! + 32 && output[i + 1] === output[i + 2]) red++;
                if (output[i]! < 64 && output[i + 1]! < 64 && output[i + 2]! < 64) black++;
            }
            expect(red).toBeGreaterThan(100);
            expect(black).toBeGreaterThan(0);
        });
        it.each(cases)(`${mode}: ${operation} uses $font for $text`, async ({ font, text, hash }) => {
            const { result, diagnostic, output } = await render(args(text), fonts.get(font));
            expect(result.exitCode, diagnostic).toBe(0);
            expect(output.length).toBe(200 * 60 * 3);
            expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
        });
        it.each([undefined, new Uint8Array([1, 2, 3])])(`${mode}: ${operation} rejects an unreadable font without overwriting output (%j)`, async font => {
            const { result, diagnostic, output } = await render(args("Hello"), font);
            expect(result.exitCode).toBe(1);
            expect(diagnostic).toContain("unable to read font");
            expect(new TextDecoder().decode(output)).toBe("KEEP");
        });
    }
}

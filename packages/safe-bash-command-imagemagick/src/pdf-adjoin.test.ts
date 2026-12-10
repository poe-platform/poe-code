import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "stored", "command"] as const) {
    it.each(["default", "-adjoin", "-write", "+write", "stdout", "split", "pattern", "single"])(`${mode} PDF %s preserves pages and pixels`, async destination => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const run = async (args: string[]) => {
            if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "stored" ? { filesystem:filesystem, cwd: "/" } : files);
            const chunks: Uint8Array[] = [];
            let stderr = "";
            const result = await createMagickCommand().execute({
                command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            return { ...result, stderr, stdoutBytes: Buffer.concat(chunks) };
        };
        const read = async (path: string) => (mode === "stored" || mode === "command") ? await readFuseFile(filesystem, path) : files.get(path)!;
        const colors = [[255, 0, 0], [0, 128, 0], [0, 0, 255]];
        for (const [index, color] of ["red", "green", "blue"].entries()) {
            expect(await run(["-size", `${6 + index}x4`, `xc:${color}`, `/in-${index}.png`])).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const inputs = destination === "single" ? ["/in-0.png"] : ["/in-0.png", "/in-1.png", "/in-2.png"];
        const target = destination === "stdout" ? "pdf:-" : destination === "pattern" ? "/out-%d.pdf" : "/out.pdf";
        const tail = destination === "-write" || destination === "+write" ? [destination, target, "null:"] : [...(destination === "split" ? ["+adjoin"] : destination === "-adjoin" ? [destination] : []), target];
        const result = await run([...inputs, ...tail]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const split = destination === "split" || destination === "pattern";
        const outputs = split ? await Promise.all([0, 1, 2].map(index => read(`/out-${index}.pdf`))) : [destination === "stdout" ? result.stdoutBytes! : await read(target)];
        for (const [outputIndex, bytes] of outputs.entries()) {
            const count = split || destination === "single" ? 1 : 3;
            expect(PdfDocument.load(bytes).pageCount).toBe(count);
            for (let page = 0; page < count; page++) {
                const index = split ? outputIndex : page;
                const image = decodeImage(bytes, { page });
                expect([image.width, image.height]).toEqual([6 + index, 4]);
                expect([...image.data.slice(0, 4)]).toEqual([...colors[index]!, 255]);
            }
        }
        if (mode === "stored" || mode === "command") expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in-0.png", "in-1.png", "in-2.png", ...(destination === "stdout" ? [] : split ? ["out-0.pdf", "out-1.pdf", "out-2.pdf"] : ["out.pdf"])].sort());
    });
    if (mode !== "command") it(`${mode} PDF preserves RGB, gray and bilevel inputs`, async () => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["-size", "3x2", "xc:red", "(", "xc:gray50", "-colorspace", "Gray", ")", "(", "xc:white", "-type", "Bilevel", ")", "/out.pdf"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "stored" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = mode === "stored" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
        expect(PdfDocument.load(bytes).pageCount).toBe(3);
        for (const [page, color] of [[255, 0, 0], [127, 127, 127], [255, 255, 255]].entries()) expect([...decodeImage(bytes, { page }).data.slice(0, 4)]).toEqual([...color, 255]);
    });
}

import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { createMagickCommand, createMontageCommand, runMontageCli, runMontageCliSync } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgZGJ2AAAAVQBHTTJw0AAAAABJRU5ErkJggg==", "base64");
const pam = Buffer.concat([Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), Buffer.from([1, 2, 3, 64])]);

// ImageMagick 7.1.2-38 Q16 HDRI: (1,2,3,64) over white yields
// RGBA16 c000c040c081ffff, retaining fractional colors until output quantization.
for (const route of ["sync", "async", "retained", "command", "magick-command"] as const)
for (const [source, bytes] of [["source.png", png], ["source.pam", pam]] as const)
for (const geometry of ["+0+0", "1x1+0+0"])
it.each([
    { options: ["-depth", "16"], output: "rgba:-", expected: [49152, 49216, 49281, 65535] },
    { options: [], output: "png:sheet.png", expected: [49152, 49216, 49281, 65535], depth: 16, type: 2 },
    { options: ["-depth", "16"], output: "png:sheet.png", expected: [49152, 49216, 49281, 65535], depth: 16, type: 2 },
    { options: ["-depth", "8"], output: "rgba:-", expected: [191, 192, 192, 255] },
    { options: ["-depth", "8"], output: "png:sheet.png", expected: [191, 192, 192, 255], depth: 1, type: 3 },
    { options: [], output: "png32:sheet.png", expected: [191, 192, 192, 255], depth: 8, type: 6 },
    { options: ["-background", "none", "-depth", "16"], output: "rgba:-", expected: [257, 514, 771, 16448] },
    { options: ["-alpha", "opaque", "-depth", "16"], output: "rgba:-", expected: [257, 514, 771, 65535] },
    { options: ["-alpha", "transparent", "-depth", "16"], output: "rgba:-", expected: [65535, 65535, 65535, 65535] }
])(`${route} ${source} ${geometry}: $options $output`, async ({ options, output, expected, depth, type }) => {
    const args = [source, "-geometry", geometry, "-tile", "1x1", "-background", "white", ...options, "-endian", "MSB", output];
    let resultBytes: Uint8Array;
    if (route === "sync" || route === "async") {
        const files = new Map<string, Uint8Array>([[source, bytes]]);
        const result = route === "sync" ? runMontageCliSync(args, files) : await runMontageCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        resultBytes = output === "rgba:-" ? result.stdoutBytes! : files.get("sheet.png")!;
    } else {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/" + source, bytes);
        if (route === "retained") {
            const result = await runMontageCli(args, { filesystem: fs, cwd: "/" });
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            resultBytes = result.stdoutBytes!;
        } else {
            const command = route === "command" ? createMontageCommand() : createMagickCommand();
            const argumentValues = createCommandArguments(route === "command" ? args : ["montage", ...args]);
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const result = await command.execute({
                command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
                stderr: { async write(chunk) { stderr.push(chunk.slice()); } }
            });
            expect(result.exitCode).toBe(0);
            expect(Buffer.concat(stderr).toString()).toBe("");
            resultBytes = Buffer.concat(stdout);
        }
        if (output !== "rgba:-") resultBytes = await readFuseFile(fs, "/sheet.png");
    }
    if (depth !== undefined) {
        const image = decodeImage(resultBytes);
        expect([resultBytes[24], resultBytes[25]]).toEqual([depth, type]);
        expect(Array.from(depth === 16 ? image.data16! : image.data)).toEqual(expected);
    } else if (options.includes("16")) {
        const data = Buffer.from(resultBytes);
        expect(Array.from({ length: data.length / 2 }, (_, index) => data.readUInt16BE(index * 2))).toEqual(expected);
    } else expect(Array.from(resultBytes)).toEqual(expected);
});

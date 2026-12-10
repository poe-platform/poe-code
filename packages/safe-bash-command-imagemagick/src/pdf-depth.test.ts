import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, dictGet, type PdfCosStream } from "@poe-code/pdf-ast";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// GhostPDL aa5e4d93b223eb4193e3d846a53cf0182aa8752e, tiff/test/images/rgb-3c-16b.tiff.
const tiff = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/tiff/rgb-3c-16b.tiff", import.meta.url)));
const source = decodeImage(tiff);
const expected = Uint8Array.from(source.data16!.filter((_, i) => i % 4 !== 3), value => Math.round(value / 257));

it("retains the reported TIFF's original 16-bit samples", () => {
    expect(createHash("sha256").update(tiff).digest("hex")).toBe("31ff3a1f416cb7281acfbcbb4b56ee8bb94e9f91489602ff2806e5a49abc03c0");
    // Native ImageMagick PDF image extracted with pdfimages, then decoded to RGB8.
    expect(createHash("sha256").update(expected).digest("hex")).toBe("d01a45bf10baeaf41ad982b3cc2a38e2e9a993c944c34658abfa78878d5ed4bd");
    expect(source).toMatchObject({ width: 157, height: 151, depth: "ushort" });
});

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const format of ["tiff", "png"] as const) {
        it(`${mode}: ${format} PDF samples match native Q16 rounding and explicit depth 8`, async () => {
            const input = format === "tiff" ? tiff : encodeImage(source, { format: "png" }).data;
            expect(decodeImage(input).data16).toEqual(source.data16);
            for (const depth of [[], ["-depth", "8"], ["-resize", "invalid"]]) {
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                const files = new Map([["/input", input]]), stdout: Uint8Array[] = [];
                await writeFuseFile(fs, "/input", input);
                const invalid = depth[0] === "-resize", sentinel = new TextEncoder().encode("existing output bytes");
                if (invalid) { await writeFuseFile(fs, "/output.pdf", sentinel); files.set("/output.pdf", sentinel); }
                const argv = ["/input", ...depth, invalid ? "/output.pdf" : "pdf:-"], argumentValues = createCommandArguments(argv);
                const result = mode === "command" ? await createMagickCommand().execute({
                    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
                    signal: new AbortController().signal, stdin: (async function* () {})(),
                    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
                    stderr: { async write() {} },
                }) : mode === "sync" ? runMagickCliSync(argv, files)
                    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
                expect(await readFuseFile(fs, "/input")).toEqual(input);
                expect(files.get("/input")).toEqual(input);
                if (invalid) {
                    expect(result.exitCode).not.toBe(0);
                    expect(await readFuseFile(fs, "/output.pdf")).toEqual(sentinel);
                    expect(files.get("/output.pdf")).toEqual(sentinel);
                    continue;
                }
                expect(result.exitCode).toBe(0);
                const output = mode === "command" ? Buffer.concat(stdout)
                    : "stdoutBytes" in result ? result.stdoutBytes as Uint8Array : new Uint8Array();
                const document = PdfDocument.load(output);
                const objects = document.cos.resolveDict(dictGet(document.getPage(0).getResourcesDict(), "XObject"))!;
                const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
                expect(dictGet(image.dict, "BitsPerComponent")).toMatchObject({ value: 8 });
                expect(Buffer.from(document.cos.decodeStream(image)).equals(Buffer.from(expected))).toBe(true);
            }
        });
    }
}

import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

const pixels = Uint8Array.from({ length: 300 * 150 * 4 }, (_, index) =>
    index % 4 === 3 ? 255 : index % 4 === 0 ? Math.floor(index / 4) % 256 : 0);
const input = encodeImage({ width: 300, height: 150, data: pixels, format: "png",
    space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

for (const mode of ["buffered", "retained", "command"]) {
    for (const before of [false, true]) {
        for (const { options, size, ppi } of [
            { options: [], size: [300, 150], ppi: [72, 72] },
            { options: ["-density", "300"], size: [72, 36], ppi: [300, 300] },
            { options: ["-units", "PixelsPerInch", "-density", "150"], size: [144, 72], ppi: [150, 150] },
            { options: ["-density", "72x144"], size: [300, 75], ppi: [72, 144] },
            { options: ["-units", "PixelsPerCentimeter", "-density", "100x50"], size: [300 * 72 / 254, 150 * 72 / 127], ppi: [254, 127] },
        ]) {
            it(`sizes PDF pages and image placement from density (${mode}, before=${before}, ${options.join(" ")})`, async () => {
                const files = new Map([["/input.png", input]]), fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/input.png", input);
                const args = [...(before ? options : []), "/input.png", ...(before ? [] : options), "/output.pdf"];
                const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
                    args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
                    stdin: (async function* () {})(), signal: new AbortController().signal,
                    stdout: { write: async () => {} }, stderr: { write: async () => {} } })
                    : await runConvertCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
                expect(result).toMatchObject({ exitCode: 0 });
                const bytes = mode === "buffered" ? files.get("/output.pdf")! : await readFuseFile(fs, "/output.pdf");
                const document = PdfDocument.load(bytes), page = document.getPage(0);
                expect(page.width).toBeCloseTo(size[0]!, 4);
                expect(page.height).toBeCloseTo(size[1]!, 4);
                const embedded = extractDocumentImages(document.cos).find(image => image.type === "image")!;
                expect(embedded).toMatchObject({ width: 300, height: 150 });
                expect(embedded.xPpi).toBeCloseTo(ppi[0]!, 4);
                expect(embedded.yPpi).toBeCloseTo(ppi[1]!, 4);
                expect(embedded.bitmap.data.length).toBe(pixels.length);
                expect(embedded.bitmap.data.every((value, index) => value === pixels[index])).toBe(true);
            });
        }
    }
}

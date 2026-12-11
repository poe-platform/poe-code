import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./interpolative-resize-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI: input.png <args> PNG24:out.png.
// Identical 5x3 RGB inputs with and without a 12x9+3+2 virtual canvas.

    it.each(fixtures)(`sync: matches native $name resize with $method`, async fixture => {
        const input = Buffer.from(fixture.input, "base64"), files = new Map([["/input.png", input]]);

        const args = ["/input.png", ...fixture.args, "/out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result, stderr).toMatchObject({ exitCode: 0 });
        const actual = decodeImage(files.get("/out.png")!);
        const expected = decodeImage(Buffer.from(fixture.output, "base64"));
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        expect(actual.data).toEqual(expected.data);
        expect(actual.virtualCanvas).toEqual(expected.virtualCanvas);
    });

for (const retained of [false, true]) {
    it.each([[], ["bogus"], ["8x5!", "-interpolative-resize", "bogus"]])(`preserves output on invalid resize, retained=${retained}, %j`, async (...options) => {
        const input = Buffer.from(fixtures[0]!.input, "base64"), existing = Buffer.from("existing output");
        const files = new Map([["/input.png", input], ["/out.png", existing]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const result = await runConvertCli(["/input.png", "-interpolative-resize", ...options, "/out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(options.length === 0 ? 11 : 1);
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!)).toEqual(existing);
    });
    it.each(["5x3!", "100%", "8x5>"])(`keeps pixels and page for unchanged geometry %s, retained=${retained}`, async geometry => {
        const input = Buffer.from(fixtures[0]!.input, "base64"), files = new Map([["/input.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const result = await runConvertCli(["/input.png", "-interpolative-resize", geometry, "/out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const actual = decodeImage(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!), expected = decodeImage(input);
        expect(actual.data).toEqual(expected.data);
        expect(actual.virtualCanvas).toEqual(expected.virtualCanvas);
    });
}

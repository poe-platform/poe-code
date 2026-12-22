import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded with ImageMagick 7.1.2-37 and 7.1.2-35 Q16-HDRI.
const samples = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/gif-ramp-dither.json.gz", import.meta.url))).toString()) as {
    name: string; args: string[]; files: Record<string, string>;
    expected: { w: number; h: number; x: number; y: number; pw: number; ph: number; delay: number; dispose: number; patch: string; visible: string }[];
}[];

for (const retained of [false, true]) {
    it.each(samples)(`matches opaque ramp GIF patches and canvases: $name (retained=${retained})`, async sample => {
        const files = new Map(Object.entries(sample.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const result = retained ? await runMagickCli(sample.args, { filesystem, cwd: "/" }) : await runConvertCli(sample.args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const gif = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(sample.expected.length);
        for (const [page, expected] of sample.expected.entries()) {
            const patch = decodeImage(gif, { page, coalesce: false });
            const display = decodeImage(gif, { page });
            expect([patch.width, patch.height, patch.virtualCanvas?.x ?? 0, patch.virtualCanvas?.y ?? 0]).toEqual([expected.pw, expected.ph, expected.x, expected.y]);
            expect([display.width, display.height]).toEqual([expected.w, expected.h]);
            expect(Buffer.from(patch.data).toString("hex")).toBe(expected.patch);
            expect(Buffer.from(display.data).toString("hex")).toBe(expected.visible);
            expect(patch.delay?.[0]).toBe(expected.delay * 10);
            expect(patch.disposal).toBe(expected.dispose);
        }
        for (const [path, hex] of Object.entries(sample.files)) {
            expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!).toString("hex")).toBe(hex);
        }
    });
}

it.each([false, true])("matches single-frame ramp assignment without animation (dither=%s)", async dither => {
    const input = Buffer.from(samples[0]!.files["/f0.pam"]!, "hex");
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const result = await runConvertCli(["/in.pam", ...(dither ? [] : ["+dither"]), "GIF:/out.gif"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = dither ? Buffer.from(samples[0]!.expected[0]!.visible, "hex") : input.subarray(input.length - 10 * 8 * 4);
    expect(decodeImage(files.get("/out.gif")!).data).toEqual(new Uint8Array(expected));
    expect(files.get("/in.pam")).toEqual(input);
});

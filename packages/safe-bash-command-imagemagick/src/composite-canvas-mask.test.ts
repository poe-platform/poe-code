import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { composite16PixelSteps } from "./composite16.js";
import { runConvertCli, runMagickCli } from "./index.js";

const reference: { files: Record<string, string>; cases: { name: string; compose: string; geometry: string; hex: string }[] } = JSON.parse(
    readFileSync(new URL("./fixtures/composite-canvas-mask.json", import.meta.url), "utf8")
);

const cases = reference.cases.map(({ name, compose, geometry, hex }) => ({
    name, files: reference.files, width: 4, height: 3, hex,
    args: ["/0.pam", "/1.pam", "/2.pam", "-geometry", geometry, "-compose", compose, "-composite"]
}));
for (const [alpha, maskAlpha, hex] of [
    [128, 0, "0000ffc0"], [128, 128, "92006ddf"], [128, 255, "ff0000ff"],
    [255, 0, "0000ffff"], [255, 128, "80007fff"], [255, 255, "ff0000ff"]
] as const) {
    const pam = (rgba: number[]) => Buffer.concat([
        Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), Buffer.from(rgba)
    ]).toString("hex");
    cases.push({ name: `Over alpha ${alpha}, mask ${maskAlpha}`, width: 1, height: 1, hex,
        files: { "/0.pam": pam([0, 0, 255, alpha]), "/1.pam": pam([255, 0, 0, 255]), "/2.pam": pam([255, 255, 255, maskAlpha]) },
        args: ["/0.pam", "/1.pam", "/2.pam", "-compose", "Over", "-composite"] });
}
for (const compose of ["Over", "Copy"]) cases.push({
    name: `${compose} with an opaque destination and shifted overlay`, width: 3, height: 1, hex: "0000ffff80007fffff0000ff",
    files: Object.fromEntries(Object.entries({
        "/base.ppm": "P3\n3 1\n255\n0 0 255 0 0 255 0 0 255\n",
        "/source.ppm": "P3\n3 1\n255\n255 0 0 255 0 0 255 0 0\n",
        "/mask.pgm": "P2\n3 1\n255\n0 128 255\n"
    }).map(([path, data]) => [path, Buffer.from(data).toString("hex")])),
    args: ["/base.ppm", "/source.ppm", "/mask.pgm", "-geometry", "+1+0", "-compose", compose, "-composite"]
});
cases.push({ name: "two-input Over", files: {}, width: 1, height: 1, hex: "aa0055bf",
    args: ["-size", "1x1", "xc:rgba(0,0,255,0.5)", "xc:rgba(255,0,0,0.5)", "-compose", "Over", "-composite"] });

for (const route of ["map", "retained"] as const) {
    it.each(cases)(`${route}: masks the composed canvas for $name`, async ({ files: input, args: operands, width, height, hex }) => {
        const files = new Map<string, Uint8Array>(Object.entries(input).map(([path, bytes]) => [path, Buffer.from(bytes, "hex")]));
        const args = [...operands, "-depth", "8", "-write", "png32:/out.png", "rgba:/out.raw"];
        let raw: Uint8Array, png: Uint8Array;
        if (route === "map") {
            const result = await runConvertCli(args, files);
            expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
            raw = files.get("/out.raw")!; png = files.get("/out.png")!;
        } else {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
            const result = await runMagickCli(args, { filesystem: fs, cwd: "/" });
            expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
            raw = await readFuseFile(fs, "/out.raw"); png = await readFuseFile(fs, "/out.png");
        }
        expect(Buffer.from(raw).toString("hex")).toBe(hex);
        const image = decodeImage(png);
        expect([image.width, image.height]).toEqual([width, height]);
        expect(Buffer.from(image.data).toString("hex")).toBe(hex);
    });
}

it("keeps mask work bounded across tile, mask-width and mask-height boundaries", () => {
    const base = { width: 4097, height: 2, hasAlpha: true, space: "srgb" as const };
    const mask = { width: 513, height: 1, hasAlpha: true, space: "srgb" as const };
    const steps = composite16PixelSteps(base, base, 0, 0, "Over", undefined, false, 0, false, undefined, false, undefined, undefined, undefined, undefined, mask);
    let input: Uint8Array | undefined, written = 0;
    for (;;) {
        const next = steps.next(input);
        if (next.done) break;
        const request = next.value;
        input = undefined;
        if (request?.kind === "read") {
            expect(request.length * 2).toBeLessThanOrEqual(16384);
            const pixel = request.image === 2 ? [255, 255, 255, 128] : request.image === 1 ? [255, 0, 0, 255] : [0, 0, 255, 128];
            input = new Uint8Array(Uint16Array.from({ length: request.length }, (_, i) => pixel[i % 4]! * 257).buffer);
        } else if (request?.kind === "write") {
            expect(request.data.byteLength).toBeLessThanOrEqual(16384);
            if (request.evaluate) continue;
            for (let i = 0; i < request.data.length; i += 4) {
                const pixel = (request.position + i) / 4;
                const expected = pixel < mask.width ? [146, 0, 109, 223] : [255, 0, 0, 255];
                expect([...request.data.subarray(i, i + 4)]).toEqual(expected);
                written++;
            }
        }
    }
    expect(written).toBe(base.width * base.height);
});

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/vid-input.json.gz", import.meta.url))).toString()) as {
    inputs: Record<string, string>;
    cases: { name: string; args: string[]; meta: string; pixels: string }[];
};

for (const route of ["map", "retained"] as const) {
    it.each(fixture.cases)(`${route}: renders $name with native labels and thumbnail pixels`, async test => {
        const files = new Map(Object.entries(fixture.inputs).reverse().map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
        const fs = createMemoryFuseFileSystem();
        try {
            for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
            const result = route === "map" ? runMagickCliSync(test.args, files)
                : await runMagickCli(test.args, { filesystem: fs, cwd: "/" });
            expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
            const meta = route === "map" ? files.get("/out.meta")! : await readFuseFile(fs, "/out.meta");
            const pixels = route === "map" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
            expect(new TextDecoder().decode(meta)).toBe(test.meta);
            const expected = Buffer.from(test.pixels, "hex");
            expect(pixels.length).toBe(expected.length);
            expect([...pixels].filter((value, index) => value !== expected[index]).length).toBe(0);
        } finally { await fs.destroy(); }
    });

    it.each([
        { input: "VID:/tile-*.pam", limits: ["-limit", "list-length", "1"], error: "list-length resource limit exceeded" },
        { input: "VID:/tile-a.pam", limits: ["-limit", "width", "127"], error: "width resource limit exceeded" },
        { input: "VID:/missing*.pam", limits: [], error: "unable to open image" },
        { input: "VID:https://example.com/image.png", limits: [], error: "VID input requires local image filenames" },
        { input: "VID:xc:red", limits: [], error: "VID input requires local image filenames" },
        { input: "VID:@/list.txt", limits: [], error: "VID input requires local image filenames" },
        { input: "VID:/recursive.vid", limits: [], error: "VID input requires local image filenames" }
    ])(`${route}: rejects $input with $limits before writing output`, async ({ input, limits, error }) => {
        const files = new Map(Object.entries(fixture.inputs).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
        const fs = createMemoryFuseFileSystem();
        try {
            for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
            const args = [...limits, "-font", "/local.ttf", "-pointsize", "8", input, "RGBA:/out.raw"];
            const result = route === "map" ? runMagickCliSync(args, files)
                : await runMagickCli(args, { filesystem: fs, cwd: "/" });
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(error);
            if (route === "map") expect(files.has("/out.raw")).toBe(false);
            else await expect(readFuseFile(fs, "/out.raw")).rejects.toThrow();
        } finally { await fs.destroy(); }
    });

    it(`${route}: bounds wildcard directories before decoding tiles`, async () => {
        const files = new Map(Array.from({ length: 257 }, (_, index) => [`/tile-${index}.pam`, new Uint8Array()] as const));
        const fs = createMemoryFuseFileSystem();
        try {
            for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
            const args = ["VID:/tile-*.pam", "RGBA:/out.raw"];
            const result = route === "map" ? runMagickCliSync(args, files)
                : await runMagickCli(args, { filesystem: fs, cwd: "/" });
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("VID image list exceeds 256 images");
        } finally { await fs.destroy(); }
    });
}

it("keeps the sorted local filenames in the generated montage directory through the async Map API", async () => {
    const files = new Map(Object.entries(fixture.inputs).reverse().map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
    const result = await runMagickCli(["-font", "/local.ttf", "-pointsize", "8", "VID:/tile-*.pam", "miff:/directory.miff"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodeImage(files.get("/directory.miff")!);
    expect(image).toMatchObject({ width: 256, height: 168, montage: {
        geometry: "128x168+0+0", directory: ["/tile-a.pam", "/tile-b.pam"]
    } });
});

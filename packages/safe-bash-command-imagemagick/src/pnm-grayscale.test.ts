import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./fixtures/pnm-grayscale.json" with { type: "json" };
import { encodeStoredImage } from "./raw-output.js";
import { magickInput } from "./stored-stack.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI bytes, verified twice per case.
const source = fixtures[0]!;
const controls = [
    { name: "explicit PBM", operations: [], output: "pbm:/out.raw" },
    { name: "monochrome", operations: ["-monochrome"], output: "pnm:/out.raw" },
    { name: "Bilevel type", operations: ["-type", "Bilevel"], output: "pnm:/out.raw" },
].map(({ name, operations, output }) => ({ name, files: source.files,
    args: ["/mono.pam", ...operations, output], expected: "50340a3320320aa020" }));

for (const mode of ["sync", "buffered", "retained"] as const) {
    it.each([...fixtures, ...controls])(`${mode}: $name`, async ({ args, files, expected }) => {
        const input = new Map(Object.entries(files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (mode === "retained") for (const [path, bytes] of input) await writeFuseFile(filesystem, path, bytes);
        const result = mode === "sync" ? runMagickCliSync(args, input)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : input);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const actual = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : input.get("/out.raw")!;
        expect(Buffer.from(actual).toString("hex")).toBe(expected);
    });

    it(`${mode}: intermediate and final sequences preserve each frame's grayscale type`, async () => {
        const bytes = Buffer.from(source.files["/mono.pam"]!, "hex");
        const files = new Map<string, Uint8Array>([["/mono.pam", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (mode === "retained") await writeFuseFile(filesystem, "/mono.pam", bytes);
        const args = ["/mono.pam", "(", "/mono.pam", "-monochrome", ")", "-write", "pnm:/first", "pnm:/last"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        for (const path of ["/first", "/last"]) {
            const actual = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
            expect(Buffer.from(actual).toString("hex")).toBe(source.expected + controls[0]!.expected);
        }
    });
}

it("keeps wide grayscale PNM transfers bounded across rows", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs: filesystem, cwd: "/", env: {}, signal }, 1);
    try {
        const width = 1027, height = 2;
        const data16 = Uint16Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 || Math.floor(i / 4) % 2 ? 65535 : 0);
        const position = storage.allocate(data16.byteLength);
        await storage.write(position, new Uint8Array(data16.buffer));
        const read = vi.spyOn(storage, "read");
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeStoredImage({
            width, height, position, storedData16: { position, length: data16.length },
            format: "pam", space: "b-w", channels: 1, hasAlpha: false, depth: "ushort", density: 72,
            [magickInput]: { imageType: "Grayscale" },
        }, storage, signal, { format: "pnm" })) {
            expect(chunk.length).toBeLessThanOrEqual(4096);
            chunks.push(chunk);
        }
        expect(read.mock.calls.length).toBeGreaterThan(1);
        for (const [, length] of read.mock.calls) expect(length).toBeLessThanOrEqual(4096);
        const raster = Buffer.from(Array.from({ length: width * height * 2 }, (_, i) => Math.floor(i / 2) % 2 ? 255 : 0));
        expect(Buffer.concat(chunks)).toEqual(Buffer.concat([Buffer.from(`P5\n${width} ${height}\n65535\n`), raster]));
    } finally { await storage.close(); }
});

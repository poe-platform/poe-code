import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 / JBIG 2.1 inputs and exact RGBA polarity.
const fixtures = [
    { hex: "000001000000000800000008000000020800031cf9ff0280ff02ff02ff02", pixel: "000000ff" },
    { hex: "000001000000000800000008000000020800031cff02ff02ff02ff02", pixel: "ffffffff" }
];
for (const retained of [false, true]) for (const input of ["/in.jbig", "JBIG:/in.jbig"]) {
    it.each(fixtures)(`reads JBIG pixels and metadata, retained=${retained}, ${input}, $pixel`, async ({ hex, pixel }) => {
        const bytes = Buffer.from(hex, "hex"), files = new Map<string, Uint8Array>([["/in.jbig", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.jbig", bytes);
        const args = [input, "-depth", "8", "RGBA:/out.raw"];
        expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(pixel.repeat(64));
        const identify = ["-format", "%m %w %h", input];
        expect(retained ? await runIdentifyCli(identify, { filesystem, cwd: "/" }) : runIdentifyCliSync(identify, files)).toMatchObject({ exitCode: 0, stdout: "JBIG 8 8", stderr: "" });
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/in.jbig") : files.get("/in.jbig")!)).toEqual(Buffer.from(hex, "hex"));
    });
}

for (const retained of [false, true]) {
    it.each([
        { limits: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], error: "resource limit" },
        { limits: ["-limit", "time", "0"], error: "time resource limit" },
        { limits: ["-limit", "width", "1"], error: "width resource limit" },
        { limits: ["-limit", "height", "1"], error: "height resource limit" }
    ])(`denies JBIG resource overages without output, retained=${retained}, $limits`, async ({ limits, error }) => {
        const bytes = Buffer.from(fixtures[0]!.hex, "hex"), files = new Map<string, Uint8Array>([["/in.jbig", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.jbig", bytes);
        const args = [...limits, "JBIG:/in.jbig", "-depth", "8", "RGBA:/out.raw"];
        const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1); expect(result.stderr).toContain(error);
        if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
        else expect(files.has("/out.raw")).toBe(false);
    });

    it.each(["00000100", fixtures[0]!.hex.slice(0, -4)])(`reports invalid JBIG input without replacing destinations, retained=${retained}, %s`, async hex => {
        const bytes = Buffer.from(hex, "hex"), sentinel = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.jbig", bytes], ["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.jbig", bytes); await writeFuseFile(filesystem, "/out.raw", sentinel);
        const args = ["JBIG:/in.jbig", "-depth", "8", "RGBA:/out.raw"];
        const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1); expect(result.stderr).toContain("Truncated JBIG");
        expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/in.jbig") : files.get("/in.jbig")!)).toEqual(Buffer.from(hex, "hex"));
    });
}

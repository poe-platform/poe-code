import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMontageCli } from "./index.js";
import fixture from "./fixtures/montage-output-limits.json" with { type: "json" };

for (const [geometry, width, height] of [["4x4+1+2>", 12, 16], ["+1+2", 8, 12]] as const) {
    it.each([
        ["width", 1, 1], ["height", 2, 1],
        ["width", width - 4, 1], ["height", height - 4, 1],
        ["width", width, 0], ["height", height, 0]
    ] as const)(`enforces montage ${geometry} %s=%i with exit %i`, async (resource, limit, exitCode) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>(fixture.inputs.map((hex, index) => [`/in${index}.png`, Buffer.from(hex, "hex")]));
        const original = new TextEncoder().encode("KEEP");
        files.set("/out.png", original);
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = ["-limit", resource, String(limit), "/in0.png", "/in1.png", "/in2.png",
            "-tile", "2x", "-geometry", geometry, "-gravity", "Center", "-background", "none", "png64:/out.png"];
        const buffered = await runMontageCli(args, files);
        const retained = await runMagickCli(["montage", ...args], { filesystem, cwd: "/" });
        expect(buffered.exitCode).toBe(exitCode);
        expect(retained.exitCode).toBe(exitCode);
        const output = await readFuseFile(filesystem, "/out.png");
        if (exitCode) {
            expect(buffered.stderr).toContain(`${resource} resource limit exceeded`);
            expect(retained.stderr).toContain(`${resource} resource limit exceeded`);
            expect(files.get("/out.png")).toEqual(original);
            expect(output).toEqual(original);
        } else {
            expect(retained).toEqual(buffered);
            const actual = decodeImage(output);
            const expected = decodeImage(geometry === "4x4+1+2>" ? Buffer.from(fixture.output, "hex") : files.get("/out.png")!);
            expect(actual).toMatchObject({ width, height });
            expect(actual.data).toEqual(expected.data);
            expect(actual.data16).toEqual(expected.data16);
            expect(decodeImage(files.get("/out.png")!).data16).toEqual(expected.data16);
        }
        expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
            .toEqual(["in0.png", "in1.png", "in2.png", "out.png"]);
    });
}

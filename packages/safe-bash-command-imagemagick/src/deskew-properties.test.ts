import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

const fixtures = [
    { name: "full", file: "deskew-threshold.png", threshold: "40%", dimensions: [68, 39] },
    { name: "ragged", file: "deskew-properties-ragged.png", threshold: "0%", dimensions: [59, 34] },
].map(fixture => ({ ...fixture, input: readFileSync(new URL(`./fixtures/${fixture.file}`, import.meta.url)) }));

    it.each(fixtures)(`expands deskew properties for $name (sync)`, async ({ input, threshold, dimensions }) => {
        const reference = runConvertCliSync(["/in.png", "-deskew", threshold, "PNG32:-"], new Map([["/in.png", input]]));
        expect(reference.exitCode, reference.stderr).toBe(0);
        const expected = decodeImage(reference.stdoutBytes!);
        expect([expected.width, expected.height]).toEqual(dimensions);
        for (const value of ["%[fx:max(w-60,0)*10]%", "%[cut]", "%[option:cut]", "invalid"]) {
            const original = new TextEncoder().encode("preserve destination");
            const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.png", original]]);

            const options = ["-set", "cut", value === "invalid" ? "invalid" : threshold, "-set", "option:cut", threshold,
                "-deskew", value === "invalid" ? "%[cut]" : value, "-set", "option:cut", "invalid"];
            const args = ["/in.png", ...options, "PNG32:/out.png"];

            const result = runConvertCliSync(args, files);
            const output = files.get("/out.png")!;
            if (value === "invalid") {
                expect(result.exitCode).not.toBe(0);
                expect(result.stderr).toContain("Invalid deskew threshold");
                expect(output).toEqual(original);
            } else {
                expect(result.exitCode).toBe(0);
                const actual = decodeImage(output);
                expect([actual.width, actual.height]).toEqual(dimensions);
                expect(actual.data).toEqual(expected.data);
            }
        }
    });

it.each(["buffered", "retained", "sync"])("expands deskew against each current image (%s)", async mode => {
    const files = new Map(fixtures.map(({ name, input }) => [`/${name}.png`, input]));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/full.png", "/ragged.png", "-deskew", "%[fx:max(w-60,0)*10]%", "/out-%d.png"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
        : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    for (const [index, fixture] of fixtures.entries()) {
        const path = `/out-${index}.png`;
        const actual = decodeImage(mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!);
        const reference = runConvertCliSync([`/${fixture.name}.png`, "-deskew", fixture.threshold, "png:-"], files);
        expect(reference.exitCode, reference.stderr).toBe(0);
        expect([actual.width, actual.height]).toEqual(fixture.dimensions);
        expect(actual.data).toEqual(decodeImage(reference.stdoutBytes!).data);
    }
});

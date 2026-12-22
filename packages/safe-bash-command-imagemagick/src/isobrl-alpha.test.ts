import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./fixtures/isobrl-alpha.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI recordings, including PBM raster controls.
for (const image of fixtures) {
    it.each(image.cases)(`packs ${image.name} with active alpha: $args`, ({ args, hex }) => {
        const files = new Map([["/in.pam", Buffer.from(image.input, "hex")]]);
        const result = runMagickCliSync(["/in.pam", ...args], files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(hex);
    });
}

for (const mode of ["buffered", "retained"] as const) {
    it.each(["isobrl", "isobrl6"])(`packs active alpha through ${mode} %s output`, async format => {
        const image = fixtures.find(image => image.name === "rgba/4")!;
        const test = image.cases.find(test => test.args.length === 3 && test.args.at(-1) === `${format}:/out.raw`)!;
        const input = Buffer.from(image.input, "hex");
        const files = new Map([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const result = await runMagickCli(["/in.pam", `${format}:/out.raw`], mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(test.hex);
    });
}

it.each(["isobrl", "isobrl6"])("streams alpha cells across chunk boundaries and padded rows (%s)", async format => {
    const args = ["-size", "2051x9", "xc:black", "-alpha", "on", `${format}:-`];
    const buffered = runMagickCliSync(args, new Map());
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const chunks: Uint8Array[] = [];
    const retained = await runMagickCli(args, {
        filesystem, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
    });
    expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
    expect(chunks.length).toBeGreaterThan(3);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(1024);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered.stdoutBytes!));
    expect(buffered.stdoutBytes).toHaveLength(3078);
});

import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./fixtures/yuv-alpha.json" with { type: "json" };

// Full planes recorded with ImageMagick 7.1.2-35 Q16-HDRI.
for (const fixture of fixtures) for (const alpha of [undefined, "on", "off", "opaque"]) {
    it(`exports exact 16-bit YUV planes for ${fixture.name}, alpha=${alpha}`, async () => {
        const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(fixture.input, "hex")]]);
        const args = ["/in.pam", "-depth", "16", ...(alpha ? ["-alpha", alpha] : []), "yuv:/out.raw"];
        expect(await runMagickCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(alpha === "off" || alpha === "opaque" ? fixture.opaque : fixture.expected);
    });
}

// The recorded Q16 planes reduced to bytes also preserve the 8-bit controls.
it.each(fixtures)("preserves the 8-bit YUV planes for $name", async fixture => {
    const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(fixture.input, "hex")]]);
    expect(await runMagickCli(["/in.pam", "-depth", "8", "yuv:/out.raw"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(fixture.expected8);
});

for (const mode of ["sync", "retained"]) {
    it(`exports the partially transparent odd-width planes through ${mode}`, async () => {
        const fixture = fixtures[3]!;
        const input = Buffer.from(fixture.input, "hex");
        const files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const args = ["/in.pam", "-depth", "16", "yuv:/out.raw"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "sync" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(Buffer.from(output).toString("hex")).toBe(fixture.expected);
    });
}

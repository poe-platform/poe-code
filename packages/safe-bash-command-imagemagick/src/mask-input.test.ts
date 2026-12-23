import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./fixtures/mask-input.json" with { type: "json" };

// Native ImageMagick 7.1.2-35 Q16-HDRI: in.pam, optionally -read-mask or
// -write-mask mask.pgm, then MIFF output. MASK reads the image, not its alpha.
for (const route of ["sync", "retained"] as const) {
    for (const name of ["/plain.miff", "/readmask.miff", "/writemask.miff"] as const) {
        it(`reads ${name} through MASK and ordinary MIFF (${route})`, async () => {
            const bytes = Buffer.from(fixtures[name], "base64"), original = Uint8Array.from(bytes);
            const files = new Map<string, Uint8Array>([[name, bytes]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, name, bytes);
            for (const prefix of ["", "MASK:"]) {
                const args = [`${prefix}${name}`, "-depth", "8", "gray:/out.raw"];
                const result = route === "sync" ? runMagickCliSync(args, files)
                    : await runMagickCli(args, { filesystem, cwd: "/" });
                expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
                const output = route === "sync" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
                expect(Buffer.from(output).toString("hex")).toBe("36b612ff");
            }
            expect(new Uint8Array(bytes)).toEqual(original);
            expect(await readFuseFile(filesystem, name)).toEqual(original);
        });
    }

    it(`rejects PAM through MASK without creating output (${route})`, async () => {
        const bytes = Buffer.from(fixtures["/in.pam"], "base64");
        const files = new Map([["/in.pam", bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", bytes);
        const args = ["MASK:/in.pam", "-depth", "8", "gray:/out.raw"];
        const result = route === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("improper image header for MIFF input");
        expect(files.has("/out.raw")).toBe(false);
        await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
    });

    it(`identifies MASK input as MIFF (${route})`, async () => {
        const bytes = Buffer.from(fixtures["/plain.miff"], "base64");
        const files = new Map([["/plain.miff", bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/plain.miff", bytes);
        const args = ["-format", "%m:%wx%h", "MASK:/plain.miff"];
        const result = route === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, { filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stdout: "MIFF:4x1", stderr: "" });
    });

    it(`enforces image limits before replacing output through MASK (${route})`, async () => {
        const bytes = Buffer.from(fixtures["/plain.miff"], "base64"), original = new TextEncoder().encode("KEEP");
        const files = new Map([["/plain.miff", bytes], ["/out.raw", original]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/plain.miff", bytes);
        await writeFuseFile(filesystem, "/out.raw", original);
        const args = ["-limit", "width", "3", "MASK:/plain.miff", "-depth", "8", "gray:/out.raw"];
        const result = route === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
        expect(route === "sync" ? files.get("/out.raw") : await readFuseFile(filesystem, "/out.raw")).toEqual(original);
    });
}

it("reads MASK input through the asynchronous Map API", async () => {
    const files = new Map([["/plain.miff", Buffer.from(fixtures["/plain.miff"], "base64")]]);
    const result = await runMagickCli(["mask:/plain.miff", "-depth", "8", "gray:/out.raw"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe("36b612ff");
});

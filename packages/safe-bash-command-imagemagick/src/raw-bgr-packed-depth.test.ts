import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./raw-bgr-packed-depth-cases.json" with { type: "json" };

for (const mode of ["sync", "buffered", "retained"] as const) {
    for (const coder of ["bgr", "bgro"]) {
        it.each(fixture.cases)(`${mode}: writes packed ${coder} depth $depth in native channel order`, async ({ depth, hex }) => {
            const input = Buffer.from(fixture.input, "hex");
            const args = ["/in.pam", "-interlace", "None", "-depth", String(depth), "-endian", "MSB", `${coder}:/out.raw`];
            let output: Uint8Array;
            if (mode === "retained") {
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/in.pam", input);
                const result = await runMagickCli(args, { filesystem: fs, cwd: "/" });
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = await readFuseFile(fs, "/out.raw");
            } else {
                const files = new Map<string, Uint8Array>([["/in.pam", input]]);
                const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = files.get("/out.raw")!;
            }
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        });
    }
}

it.each([
    { coder: "bgra", depth: 9, interlace: "None", hex: "00003ffff0" },
    { coder: "bgr", depth: 9, interlace: "Line", hex: "00000000ff80" },
    { coder: "bgr", depth: 9, interlace: "Plane", hex: "ff8000000000" },
    { coder: "bgr", depth: 8, interlace: "None", hex: "0000ff" },
    { coder: "bgr", depth: 16, interlace: "None", hex: "00000000ffff" },
])("preserves $coder depth $depth interlace $interlace channel order", ({ coder, depth, interlace, hex }) => {
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(["xc:red", "-depth", String(depth), "-interlace", interlace, "-endian", "MSB", `${coder}:/out.raw`], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(hex);
});

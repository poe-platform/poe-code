import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Complete RGBA8 outputs recorded with ImageMagick 7.1.2-35 Q16-HDRI.
for (const { mode, rgb, rgba } of [
    { mode: "DstIn", rgb: "14283c002864c840c85a28800a5aaac09632dcff50c82880", rgba: "14283c002864c810c85a28600a5aaa009632dc0050c82800" },
    { mode: "SrcIn", rgb: "14283c00082d1740691932800a5aaac09632dcff50c82880", rgba: "14283c00020b06104f1326600a5aaa009632dc0050c82800" },
]) {
    for (const outside of [undefined, "false", "true"]) {
        it(`${mode} preserves uncovered RGBA bytes with RGB source and outside-overlay=${outside ?? "default"}`, async () => {
            const files = new Map([
                ["/dst.pam", Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
                    Buffer.from("14283c002864c840c85a28800a5aaac09632dcff50c82880", "hex")])],
                ["/src.pam", Buffer.concat([Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
                    Buffer.from("1eb45ad23264", "hex")])],
            ]);
            const args = ["/dst.pam", "/src.pam", "-geometry", "+1+0", "-compose", mode,
                ...(outside === undefined ? [] : ["-define", `compose:outside-overlay=${outside}`]), "-composite", "-depth", "8", "rgba:/out.raw"];
            expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(rgb);

            if (outside === undefined) {
                const filesystem = createMemoryFuseFileSystem();
                onTestFinished(() => filesystem.destroy());
                for (const name of ["/dst.pam", "/src.pam"]) await writeFuseFile(filesystem, name, files.get(name)!);
                expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
                expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(rgb);

                // Active source alpha still clears uncovered destination alpha by default.
                const source = Buffer.concat([Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
                    Buffer.from("1eb45a40d23264c0", "hex")]);
                files.set("/src.pam", source);
                expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
                expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(rgba);
                await writeFuseFile(filesystem, "/src.pam", source);
                expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
                expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(rgba);
            }
        });
    }
}

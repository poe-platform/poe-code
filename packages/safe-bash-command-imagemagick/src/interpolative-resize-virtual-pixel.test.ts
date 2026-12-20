import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./interpolative-resize-virtual-pixel-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI, 5x4 PAM -> 8x7 RGBA.
for (const retained of [false, true]) for (const fixture of fixtures) for (const { method, rgba } of fixture.methods) {
    it.each([
        { name: "explicit method", inputs: ["/in.pam", "-virtual-pixel", method], expected: rgba },
        { name: "reset after loading", inputs: ["/in.pam", "-virtual-pixel", method, "+virtual-pixel"], expected: rgba },
        { name: "reset inherited method", inputs: ["-virtual-pixel", method, "/in.pam", "+virtual-pixel"], expected: rgba },
        { name: "reset before loading", inputs: ["-virtual-pixel", method, "+virtual-pixel", "/in.pam"], expected: fixture.edge },
        { name: "explicit edge override", inputs: ["/in.pam", "-virtual-pixel", method, "+virtual-pixel", "-virtual-pixel", "edge"], expected: fixture.edge }
    ])(`resizes ${fixture.name} with ${method}: $name, retained=${retained}`, async ({ inputs, expected }) => {
        const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(fixture.input, "hex")]]);
        const args = [...inputs, "-interpolative-resize", "8x7!", "-depth", "8",
            "-write", "png32:/out.gif", "-write", "rgba:/out.raw", "-format", "%wx%h%O:%[colorspace];", "info:/out.meta"];
        if (retained) {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.pam", files.get("/in.pam")!);
            expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
            for (const path of ["/out.gif", "/out.raw", "/out.meta"]) files.set(path, Buffer.from(await readFuseFile(filesystem, path)));
        } else {
            expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        }
        expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
        const png = decodeImage(files.get("/out.gif")!);
        expect([png.width, png.height]).toEqual([8, 7]);
        expect(Buffer.from(png.data).toString("hex")).toBe(expected);
        expect(Buffer.from(files.get("/out.meta")!).toString()).toBe("8x7+0+0:sRGB;");
    });
}

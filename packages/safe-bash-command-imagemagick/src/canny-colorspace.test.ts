import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and -38 Q16-HDRI report Gray for both inputs.
// Check metadata independently of Canny edge placement.
const inputs = [
    { name: "opaque", pixels: "000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff" },
    { name: "mixed alpha", pixels: "000000ff2f0d61805e1ac2008d27234013471d8042547e007161df40a06e40ff268e3a00559b9b4084a8fcffb3b55d80" }
];

describe.each(["buffered", "retained"] as const)("Canny colorspace (%s)", mode => {
    it.each(inputs)("reports Gray after Canny on $name input and intermediate writes", async ({ pixels }) => {
        const input = Buffer.concat([
            Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            Buffer.from(pixels, "hex")
        ]);
        const files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (mode === "retained") await writeFuseFile(fs, "/in.pam", input);
        const args = ["/in.pam", "-canny", "0x1+10%+30%", "-depth", "8",
            "-write", "png32:/out.gif", "-write", "rgba:/out.raw",
            "-format", "%wx%h%O:%[colorspace];%[channels]", "info:/out.meta"];
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const metadata = mode === "buffered" ? files.get("/out.meta")! : await readFuseFile(fs, "/out.meta");
        expect(new TextDecoder().decode(metadata)).toBe("4x3+0+0:Gray;gray  1.0");
        const raw = mode === "buffered" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
        const png = mode === "buffered" ? files.get("/out.gif")! : await readFuseFile(fs, "/out.gif");
        expect(decodeImage(png).data).toEqual(raw);
        expect(raw).toHaveLength(4 * 3 * 4);
        for (let offset = 0; offset < raw.length; offset += 4) {
            expect([...raw.subarray(offset, offset + 4)]).toEqual([raw[offset], raw[offset], raw[offset], 255]);
        }
    });
});

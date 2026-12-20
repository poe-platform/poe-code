import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./affine-interpolation-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI: fractional affine mapping,
// transparent virtual pixels, and input alpha values 0, 85, 170, 255.
const input = Buffer.from(fixtures.input, "base64");
const bilinear = fixtures.cases.find(reference => reference.method === "bilinear")!;
const cases = [
    ...fixtures.cases.map(reference => ({ ...reference, options: ["-interpolate", reference.method] })),
    { ...bilinear, method: "default", options: [] },
    { ...bilinear, method: "reset", options: ["-interpolate", "nearest", "+interpolate"] },
];

for (const retained of [false, true]) {
    it.each(cases)(`AffineProjection point sampling honors $method, retained=${retained}`, async ({ options, rgba }) => {
        const files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const argv = ["/in.pam", ...options, "-background", "none", "-virtual-pixel", "transparent",
            "-filter", "point", "-define", "distort:viewport=16x12+0+0",
            "-distort", "AffineProjection", "1.5,0,0,0.75,0.125,0.125", "-depth", "8",
            "-write", "RGBA:/out.raw", "-format", "%wx%h%O;", "info:/out.meta"];
        if (retained) await writeFuseFile(filesystem, "/in.pam", input);
        const result = retained
            ? await runMagickCli(argv, { filesystem, cwd: "/" })
            : await runConvertCli(argv, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(output)).toEqual(Buffer.from(rgba, "base64"));
        expect(Buffer.from(metadata).toString()).toBe("16x12+0+0;");
    });
}

import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";
import fixture from "./colorspace-icc-fixture.json" with { type: "json" };

// 3x3 reduction of LibreOffice tdf138818.tif, retaining its Dot Gain 15% ICC.
const input = Buffer.from(fixture.gray, "base64");
const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";

it.each([
    { options: [], keep: true },
    { options: ["-colorspace", "Gray"], keep: true },
    { options: ["-set", "colorspace", "sRGB"], keep: true },
    { options: ["-type", "TrueColor"], keep: true },
    { options: ["-colorspace", "sRGB"], keep: false },
    { options: ["-colorspace", "sRGB", "-type", "TrueColor"], keep: false },
    { options: ["-colorspace", "sRGB", "+profile", "icc"], keep: false },
])(`sync: ICC with $options`, async ({ options, keep }) => {

    const files = new Map([["/input.png", new Uint8Array(input)]]);

    const args = ["/input.png", "-set", "comment", "preserved", ...options, "/output.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("/output.png")!;
    const metadata = spawnSync(magick, ["-", "-format", "%[profiles]|%[comment]", "info:"], { input: output, encoding: "utf8" });
    expect(metadata.status, metadata.stderr).toBe(0);
    expect(metadata.stdout).toBe(`${keep ? "icc" : ""}|preserved`);
    if (keep) {
        expect(spawnSync(magick, ["-", "icc:-"], { input: output }).stdout)
            .toEqual(spawnSync(magick, ["-", "icc:-"], { input }).stdout);
    }
    const native = spawnSync(magick, ["-", ...options, "-depth", "8", "rgba:-"], { input });
    expect(native.status, native.stderr.toString()).toBe(0);
    expect(spawnSync(magick, ["-", "-depth", "8", "rgba:-"], { input: output }).stdout).toEqual(native.stdout);
});

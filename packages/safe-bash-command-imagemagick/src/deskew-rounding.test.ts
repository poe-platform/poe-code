import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// Native PNG24: three black polygons on a 96x48 white canvas, rising 4px over 72px.
const input = readFileSync(new URL("./fixtures/deskew-rounding.png", import.meta.url));
// ImageMagick 7.1.2-35 Q16-HDRI full RGBA references.
const expectedHashes = {
    "red": "74c3b38a153032c37adbf97544fdd9bca616ae99fb21329bd5fa7198de8266d3",
    "none": "9f2ee1d386f86ac284cabccd55d34d6c905bfc135489f830b502ebe0c4b2d3e3",
    "white": "a38fe692ad02453cbdf95d0eb175a3f34b818f3a3ef8f914982ec3a5ffa1b672"
};
for (const background of ["red", "none", "white"]) {
    it.each(["buffered", "retained", "sync"])(`matches native deskew edge samples on ${background} (%s)`, async mode => {
        const files = new Map([["/input.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const options = ["-background", background, "-deskew", "40%"];
        const args = ["/input.png", ...options, "png:-"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const actual = decodeImage(result.stdoutBytes!);
        expect([actual.width, actual.height]).toEqual([101, 56]);
        const offset = (51 * actual.width + 58) * 4;
        expect([...actual.data.slice(offset, offset + 4)]).toEqual(background === "red" ? [255, 128, 128, 255] : background === "none" ? [255, 255, 255, 128] : [255, 255, 255, 255]);
        if (background === "none") expect([...actual.data.slice(81 * 4, 82 * 4)]).toEqual([0, 0, 0, 0]);
        expect(createHash("sha256").update(actual.data).digest("hex")).toBe(expectedHashes[background as keyof typeof expectedHashes]);
    });
}

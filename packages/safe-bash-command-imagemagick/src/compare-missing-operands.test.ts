import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runCompareCli, runCompareCliSync, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35: one operand prints usage and "missing required argument";
// two image operands without an output report "missing an image filename".
// Keep the package's compact usage and omit native source-file/line suffixes.
const usage = "Usage: compare [-metric AE|MAE|MEPP|MSE|RMSE|Fuzz|PSNR|SSIM|PAE|NCC|DPC|PHASH] [-fuzz value%] [-highlight-color color] [-lowlight-color color] reference.png candidate.png diff.png\n";

for (const mode of ["memory", "sync", "retained"] as const) {
    for (const present of [false, true]) {
        it(`reports a single operand before decoding it (${mode}, present=${present})`, async () => {
            const bytes = new TextEncoder().encode("not an image");
            const files = new Map(present ? [["only.png", bytes]] : []);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (present) await writeFuseFile(filesystem, "/only.png", bytes);
            const before = await readFuseDirectory(filesystem, "/");
            const result = mode === "sync" ? runCompareCliSync(["only.png"], files)
                : await runCompareCli(["only.png"], mode === "memory" ? files : { filesystem, cwd: "/" });
            expect(result).toEqual({ exitCode: 2, stdout: usage, stderr: "compare: missing required argument\n" });
            expect([...files]).toEqual(present ? [["only.png", bytes]] : []);
            expect(await readFuseDirectory(filesystem, "/")).toEqual(before);
            if (present) expect(await readFuseFile(filesystem, "/only.png")).toEqual(bytes);
        });
    }
    it(`keeps the two-operand diagnostic and files (${mode})`, async () => {
        const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
        const files = new Map([["a.ppm", bytes], ["b.ppm", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [name, value] of files) await writeFuseFile(filesystem, `/${name}`, value);
        const before = await readFuseDirectory(filesystem, "/");
        const result = mode === "sync" ? runCompareCliSync(["a.ppm", "b.ppm"], files)
            : await runCompareCli(["a.ppm", "b.ppm"], mode === "memory" ? files : { filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 2, stdout: "", stderr: "compare: missing an image filename\n" });
        expect([...files]).toEqual([["a.ppm", bytes], ["b.ppm", bytes]]);
        expect(await readFuseDirectory(filesystem, "/")).toEqual(before);
        for (const name of files.keys()) expect(await readFuseFile(filesystem, `/${name}`)).toEqual(bytes);
    });
}

it("prints usage for a single operand through magick compare", async () => {
    expect(await runMagickCli(["compare", "only.png"], new Map())).toEqual({
        exitCode: 2, stdout: usage, stderr: "compare: missing required argument\n"
    });
});

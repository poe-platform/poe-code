import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47 (ImageMagick 7.1.2-37 Q8).
const layerHash = "21802562448051450601daf57de624e1b21e70e8d18147acf65f59466d110dd8";
for (const format of ["psd", "psb"]) for (const prefix of ["", `${format}:`]) {
    it.each(["", "[0]", "[1]"])(`reads retained ${prefix}input.${format}%s for conversion and identify`, async selector => {
        const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
        const bytes = readFileSync(new URL(`./fixtures/psd-zip/input.${format}`, import.meta.url));
        await writeFuseFile(fs, `/input.${format}`, bytes);
        const input = `${prefix}input.${format}${selector}`, io = { filesystem: fs, cwd: "/" };
        const result = await runConvertCli([input, "-depth", "8", "rgba:/out.raw"], io);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = await readFuseFile(fs, "/out.raw");
        expect(output.length).toBe(64 * 64 * 4 * (selector ? 1 : 2));
        if (selector !== "[0]") expect(createHash("sha256").update(output.subarray(output.length - 64 * 64 * 4)).digest("hex")).toBe(layerHash);
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], io))
            .toEqual({ exitCode: 0, stdout: "PSD 64 64;".repeat(selector ? 1 : 2), stderr: "" });
    });
}

it.each(["buffered", "sync"])("reads ZIP layer sequences through the %s entrypoint", async route => {
    const bytes = readFileSync(new URL("./fixtures/psd-zip/input.psb", import.meta.url));
    const files = new Map([["/input.psb", bytes]]), args = ["psb:/input.psb", "-depth", "8", "rgba:/out.raw"];
    const result = route === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(createHash("sha256").update(files.get("/out.raw")!.subarray(64 * 64 * 4)).digest("hex")).toBe(layerHash);
    const identifyArgs = ["-format", "%m %w %h;", "psb:/input.psb"];
    expect(route === "sync" ? runIdentifyCliSync(identifyArgs, files) : await runIdentifyCli(identifyArgs, files))
        .toEqual({ exitCode: 0, stdout: "PSD 64 64;PSD 64 64;", stderr: "" });
});

it.each(["input.psd", "psd:input.psd", "input.psb", "psb:input.psb"])("converts %s ZIP layers to PNG", async input => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    const file = input.split(":").at(-1)!;
    await writeFuseFile(fs, `/${file}`, readFileSync(new URL(`./fixtures/psd-zip/${file}`, import.meta.url)));
    expect(await runConvertCli([input, "-depth", "8", "out.png"], { filesystem: fs, cwd: "/" }))
        .toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodeImage(await readFuseFile(fs, "/out-1.png"));
    expect(createHash("sha256").update(image.data).digest("hex")).toBe(layerHash);
});

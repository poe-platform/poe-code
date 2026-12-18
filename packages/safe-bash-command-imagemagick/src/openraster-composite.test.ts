import { readFileSync } from "node:fs";
import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/openraster-composite/${name}.png`, import.meta.url)));

for (const route of ["sync", "retained"])
it.each([false, true])(`${route}: OpenRaster preview and thumbnail (explicit reset=%s)`, async reset => {
    const sources = new Map(["background", "badge", "foreground"].map(name => [`/${name}.png`, fixture(name)]));
    const files = new Map<string, Uint8Array>([...sources].map(([path, bytes]) => [path, bytes.slice()]));
    const argv = ["/background.png", "/badge.png", "-geometry", "-16+170", "-compose", "over", "-composite",
        "/foreground.png", ...(reset ? ["-geometry", "+0+0"] : []), "-compose", "over", "-composite",
        "-write", "/mergedimage.png", "-thumbnail", "128x128", "/thumbnail.png"];
    let result;
    if (route === "sync") {
        result = runMagickCliSync(argv, files);
    } else {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        result = await runMagickCli(argv, { filesystem: fs, cwd: "/" });
        expect(result.stderr).toBe("");
        for (const path of [...sources.keys(), "/mergedimage.png", "/thumbnail.png"]) files.set(path, await readFuseFile(fs, path));
    }
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    for (const [path, bytes] of sources) expect(files.get(path)).toEqual(bytes);
    const actual = decodeImage(files.get("/mergedimage.png")!);
    const expected = decodeImage(fixture("expected"));
    expect([actual.width, actual.height]).toEqual([320, 200]);
    expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true);
    const thumbnail = decodeImage(files.get("/thumbnail.png")!);
    const reference = decodeImage(fixture("thumbnail"));
    expect([thumbnail.width, thumbnail.height]).toEqual([128, 80]);
    // The portable and native resamplers can round differently at edges.
    const error = thumbnail.data.reduce((sum, value, i) => sum + Math.abs(value - reference.data[i]!), 0) / thumbnail.data.length;
    expect(error).toBeLessThanOrEqual(2);
});

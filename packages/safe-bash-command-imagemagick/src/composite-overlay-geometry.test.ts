import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-38 Q16-HDRI. Geometry belongs to existing
// images, survives clones, and is not inherited by subsequent image reads.
const cases: { name: string; args: string[]; hex: string; exitCode: number }[] = JSON.parse(
    readFileSync(new URL("./fixtures/composite-overlay-geometry.json", import.meta.url), "utf8")
);

for (const route of ["sync", "retained"])
it.each(cases)(`${route}: $name`, async ({ args, hex, exitCode }) => {
    const argv = [...args, "-depth", "8", "rgba:/out"];
    let pixels: Uint8Array | undefined;
    let result;
    if (route === "sync") {
        const files = new Map<string, Uint8Array>();
        result = runMagickCliSync(argv, files);
        pixels = files.get("/out");
    } else {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        result = await runMagickCli(argv, { filesystem: fs, cwd: "/" });
        if (!exitCode) pixels = await readFuseFile(fs, "/out");
    }
    expect(result.exitCode).toBe(exitCode);
    if (exitCode) expect(result.stderr).toContain("no images found for operation '-geometry'");
    else expect(result.stderr).toBe("");
    expect(Buffer.from(pixels ?? []).toString("hex")).toBe(hex);
});

it("convert shares overlay geometry handling", () => {
    const files = new Map<string, Uint8Array>();
    const { args, hex } = cases[0]!;
    expect(runMagickCliSync(["convert", ...args, "-depth", "8", "rgba:/out"], files).exitCode).toBe(0);
    expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(hex);
});

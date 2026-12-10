import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync, runMagickCli } from "./index.js";

for (const entry of ["sync", "async", "filesystem", "magick"] as const) {
    it(`preserves comparisons with diagnostic options through ${entry}`, async () => {
        const a = await sharp(Buffer.from("102030ff8090a0ff", "hex"), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const b = await sharp(Buffer.from("102030ff8090f0ff", "hex"), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        for (const identical of [false, true]) {
            let expectedPixels: number[] | undefined;
            let expectedStderr = "";
            for (const options of [[], ["-quiet"], ["-regard-warnings"], ["-verbose"], ["-quiet", "-verbose"], ["-verbose", "+verbose"], ["+quiet", "+regard-warnings"]]) {
                const files = new Map([["a.png", a], ["b.png", identical ? a : b]]);
                const filesystem = createMemoryFuseFileSystem();
                onTestFinished(() => filesystem.destroy());
                for (const [name, bytes] of files) await writeFuseFile(filesystem, `/${name}`, bytes);
                const args = [...options, "a.png", "b.png", "o.png"];
                const result = entry === "sync" ? runCompareCliSync(args, files)
                    : entry === "magick" ? await runMagickCli(["compare", ...args], files)
                    : await runCompareCli(args, entry === "filesystem" ? { filesystem:filesystem, cwd: "/" } : files);
                expect(result.exitCode).toBe(identical ? 0 : 1);
                expect(result.stdout).toBe("");
                if (options.length === 0) expectedStderr = result.stderr;
                if (options.includes("-verbose") && !options.includes("+verbose")) {
                    expect(result.stderr).toContain("a.png PNG 2x1");
                    expect(result.stderr).toContain("b.png PNG 2x1");
                    expect(result.stderr).toContain("Image: a.png\n  Channel distortion: Undefined\n");
                    expect(result.stderr).toContain("a.png=>o.png PNG 2x1");
                } else expect(result.stderr).toBe(expectedStderr);
                const bytes = entry === "filesystem" ? await readFuseFile(filesystem, "/o.png") : files.get("o.png")!;
                const pixels = [...await sharp(bytes).ensureAlpha().raw().toBuffer()];
                if (!expectedPixels) expectedPixels = pixels;
                expect(pixels).toEqual(expectedPixels);
            }
        }
    });
}

it("suppresses color warnings independently of warning exit status", async () => {
    const a = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
    for (const options of [["-quiet"], ["-regard-warnings"], ["-quiet", "-regard-warnings"], ["-regard-warnings", "+regard-warnings"]]) {
        const files = new Map([["a.png", a]]);
        const result = await runCompareCli([...options, "-highlight-color", "nope", "a.png", "a.png", "o.png"], files);
        expect(result.exitCode).toBe(options.includes("-regard-warnings") && !options.includes("+regard-warnings") ? 2 : 0);
        expect(result.stderr.includes("unrecognized color")).toBe(!options.includes("-quiet"));
        expect(result.stderr).toContain("0 (0)");
        expect(files.has("o.png")).toBe(true);
    }
});

it("includes per-channel and aggregate distortion in verbose details", async () => {
    const result = await runCompareCli(["-verbose", "-metric", "RMSE", "xc:red", "xc:blue", "null:"], new Map());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Channel distortion: RMSE\n    red: 65535 (1)\n    green: 0 (0)\n    blue: 65535 (1)\n    all: 53509.1 (0.816497)\n");
});

for (const entry of ["sync", "async", "filesystem", "magick"] as const) {
    for (const metric of ["RMSE", "MAE"]) {
        it(`reports channel values for ${metric} through ${entry}`, async () => {
            const args = ["-verbose", "-metric", metric, "xc:red", "xc:blue", "null:"];
            const fixtureFs1 = createMemoryFuseFileSystem();
            onTestFinished(() => fixtureFs1.destroy());
            const result = entry === "sync" ? runCompareCliSync(args, new Map())
                : entry === "magick" ? await runMagickCli(["compare", ...args], new Map())
                : await runCompareCli(args, entry === "filesystem" ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
            expect(result.stderr).toContain("    red: 65535 (1)\n    green: 0 (0)\n    blue: 65535 (1)\n");
            expect(result.stderr).not.toContain("alpha:");
        });
    }
}

it("respects selected channels and precision in verbose metrics", async () => {
    const result = await runCompareCli(["-verbose", "-metric", "MAE", "-precision", "3", "-channel", "R", "xc:red", "xc:blue", "null:"], new Map());
    expect(result.stderr).toContain("    red: 6.55e+04 (1)\n    green: 0 (0)\n    blue: 0 (0)\n    all: 6.55e+04 (1)\n");
});

it("reports alpha distortion alongside associated color channels", async () => {
    const result = await runCompareCli(["-verbose", "-metric", "RMSE", "-channel", "RGBA", "xc:rgba(255,0,0,0.5)", "xc:rgba(0,0,255,0.25)", "null:"], new Map());
    expect(result.stderr).toContain("    alpha:");
    for (const [channel, name] of [["R", "red"], ["G", "green"], ["B", "blue"], ["A", "alpha"]]) {
        const selected = await runCompareCli(["-metric", "RMSE", "-channel", channel!, "xc:rgba(255,0,0,0.5)", "xc:rgba(0,0,255,0.25)", "null:"], new Map());
        expect(result.stderr).toContain(`    ${name}: ${selected.stderr}\n`);
    }
});

it("uses grayscale and CMYK channel names", async () => {
    const gray = await runCompareCli(["-verbose", "-metric", "RMSE", "-colorspace", "gray", "xc:red", "xc:blue", "null:"], new Map());
    expect(gray.stderr).toContain("    gray:");
    expect(gray.stderr).not.toContain("    red:");
    const cmyk = await runCompareCli(["-verbose", "-metric", "MAE", "-colorspace", "CMYK", "xc:red", "xc:blue", "null:"], new Map());
    for (const channel of ["cyan", "magenta", "yellow", "black"]) expect(cmyk.stderr).toContain(`    ${channel}:`);
    expect(cmyk.stderr).not.toContain("    red:");
});

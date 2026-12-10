import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import jpeg from "jpeg-js";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

for (const retained of [false, true]) for (const alpha of [0, 128, 255]) {
  it(`drops JPEG alpha without blending, retained=${retained}, alpha=${alpha}`, async () => {
    const data = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([72, 65, 55, alpha], i);
    const png = encodeImage({ width: 8, height: 8, data, format: "raw", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
    const files = new Map([["in.png", png]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", png);
    const result = await runConvertCli(["in.png", "-quality", "100", "-write", "out.jpg", "-write", "preserved.png", "-alpha", "off", "control.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const output = retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!;
    const control = retained ? await readFuseFile(fs, "/control.jpg") : files.get("control.jpg")!;
    expect(output).toEqual(control);
    const final = await runConvertCli(["in.png", "-quality", "100", "final.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(final.exitCode, final.stderr).toBe(0);
    expect(retained ? await readFuseFile(fs, "/final.jpg") : files.get("final.jpg")!).toEqual(control);
    const decoded = jpeg.decode(output, { useTArray: true });
    for (let channel = 0; channel < 3; channel++) expect(Math.abs(decoded.data[channel]! - data[channel]!)).toBeLessThanOrEqual(2);
    const flattened = await runConvertCli(["preserved.png", "-background", "white", "-flatten", "-quality", "100", "flat.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(flattened.exitCode, flattened.stderr).toBe(0);
    const flat = jpeg.decode(retained ? await readFuseFile(fs, "/flat.jpg") : files.get("flat.jpg")!, { useTArray: true });
    for (let channel = 0; channel < 3; channel++) expect(Math.abs(flat.data[channel]! - (data[channel]! * alpha / 255 + 255 - alpha))).toBeLessThanOrEqual(2);
  });
}

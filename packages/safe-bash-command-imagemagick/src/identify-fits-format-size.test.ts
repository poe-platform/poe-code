import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Exact 3x2x3 BITPIX=8 input and recorded ImageMagick 7.1.2-35 Q16 HDRI output.
const cube = new Uint8Array(5760);
cube.set(new TextEncoder().encode([
    "SIMPLE  =                    T", "BITPIX  =                    8",
    "NAXIS   =                    3", "NAXIS1  =                    3",
    "NAXIS2  =                    2", "NAXIS3  =                    3", "END"
].map(card => card.padEnd(80)).join("").padEnd(2880)));
cube.set([0, 5, 12, 15, 19, 20, 65, 70, 79, 80, 90, 94, 145, 160, 180, 220, 240, 255], 2880);

it.each([
    ["[0-1]", "0=0B;1=5760B;"],
    ["[1-2]", "1=0B;2=5760B;"],
    ["[2,0]", "2=5760B;0=0B;"],
    ["", "0=5760B;1=5760B;2=5760B;"],
    ["[0]", "0=5760B;"]
])("reports FITS blob sizes for %s through sync, buffered and retained identify", async (selector, stdout) => {
    const files = new Map([["/cube.fits", cube]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/cube.fits", cube);
    const read = vi.spyOn(fs, "read");
    const args = ["-format", "%s=%b;", `/cube.fits${selector}`];
    const expected = { exitCode: 0, stdout, stderr: "" };
    const results = [runIdentifyCliSync(args, files), await runIdentifyCli(args, files),
        await runIdentifyCli(args, { filesystem: fs, cwd: "/" })];
    for (const result of results) expect.soft(result).toEqual(expected);
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
    expect(read.mock.calls.reduce((total, call) => total + call[3], 0)).toBeLessThanOrEqual(cube.length);
});

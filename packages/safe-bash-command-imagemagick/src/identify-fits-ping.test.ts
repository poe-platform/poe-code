import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Exact 3x2x3 BITPIX 8 cube from the ImageMagick 7.1.2-35 Q16 HDRI recording.
const cube = new Uint8Array(5760);
cube.set(new TextEncoder().encode([
    "SIMPLE  =                    T", "BITPIX  =                    8",
    "NAXIS   =                    3", "NAXIS1  =                    3",
    "NAXIS2  =                    2", "NAXIS3  =                    3", "END"
].map(card => card.padEnd(80)).join("").padEnd(2880)));
cube.set([0, 5, 12, 15, 19, 20, 65, 70, 79, 80, 90, 94, 145, 160, 180, 220, 240, 255], 2880);

// Recorded summary fields, excluding filename, blob ownership and timing.
it.each([
    { args: ["/cube.fits[0-1]"], colors: ["Grayscale Gray", "sRGB"] },
    { args: ["+ping", "/cube.fits[0-1]"], colors: ["Grayscale Gray", "Grayscale Gray"] },
    { args: ["/cube.fits[2,0]"], colors: ["sRGB", "Grayscale Gray"] },
    { args: ["+ping", "/cube.fits[2,0]"], colors: ["Grayscale Gray", "Grayscale Gray"] },
    { args: ["/cube.fits[1]"], colors: ["sRGB"] },
    { args: ["+ping", "/cube.fits[1]"], colors: ["Grayscale Gray"] },
    { args: ["/cube.fits"], colors: ["Grayscale Gray", "Grayscale Gray", "Grayscale Gray"] },
    { args: ["-ping", "/cube.fits[0-1]"], colors: ["Grayscale Gray", "sRGB"] }
])("matches FITS ping summary colors for $args", async ({ args, colors }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/cube.fits", cube);
    const read = vi.spyOn(filesystem, "read");
    for (const result of [runIdentifyCliSync(args, new Map([["/cube.fits", cube]])),
        await runIdentifyCli(args, { filesystem, cwd: "/" })]) {
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect.soft(result.stdout.trimEnd().split("\n").map(line => {
            const columns = line.split(" ").slice(1);
            return columns.slice(0, columns[4] === "Grayscale" ? 6 : 5).join(" ");
        })).toEqual(colors.map(color => `FITS 3x2 3x2+0+0 8-bit ${color}`));
    }
    expect(read.mock.calls.reduce((total, call) => total + call[3], 0)).toBeLessThanOrEqual(cube.length);
});

it("keeps selected FITS format reads grayscale with their decoded pixels", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/cube.fits", cube);
    const args = ["-format", "%[colorspace]:%[pixel:p{0,0}];", "/cube.fits[1]"];
    const expected = { exitCode: 0, stdout: "Gray:gray(80);", stderr: "" };
    expect(runIdentifyCliSync(args, new Map([["/cube.fits", cube]]))).toEqual(expected);
    expect(await runIdentifyCli(args, { filesystem, cwd: "/" })).toEqual(expected);
});

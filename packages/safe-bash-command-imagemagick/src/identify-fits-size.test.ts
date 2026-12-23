import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Exact 3x2x3 BITPIX 8 input from the ImageMagick 7.1.2-35 Q16 HDRI recording.
const cube = new Uint8Array(5760);
const cards = ["SIMPLE  =                    T", "BITPIX  =                    8", "NAXIS   =                    3",
    "NAXIS1  =                    3", "NAXIS2  =                    2", "NAXIS3  =                    3", "END"];
cube.set(new TextEncoder().encode(cards.map(card => card.padEnd(80)).join("").padEnd(2880)));
cube.set([0, 5, 12, 15, 19, 20, 65, 70, 79, 80, 90, 94, 145, 160, 180, 220, 240, 255], 2880);

// Recorded size columns; filename rewriting, colorspace and timing are independent.
it.each([
    { args: ["/cube.fits"], sizes: [undefined, undefined, "5760B"] },
    { args: ["+ping", "/cube.fits"], sizes: [undefined, undefined, "5760B"] },
    { args: ["/cube.fits[0]"], sizes: ["5760B"] },
    { args: ["/cube.fits[2,0]"], sizes: ["5760B", undefined] },
    { args: ["+ping", "/cube.fits[2,0]"], sizes: ["5760B", undefined] }
])("reports the owning FITS plane's blob size for $args", async ({ args, sizes }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/cube.fits", cube);
    const files = new Map([["/cube.fits", cube]]);
    const read = vi.spyOn(filesystem, "read");
    for (const result of [runIdentifyCliSync(args, files), await runIdentifyCli(args, { filesystem, cwd: "/" })]) {
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdout.trimEnd().split("\n").map(line => line.split(" ").find(column => column.endsWith("B") && Number.isFinite(Number.parseFloat(column))))).toEqual(sizes);
    }
    expect(read.mock.calls.reduce((total, call) => total + call[3], 0)).toBeLessThan(cube.length * 8);
});

it("keeps the FITS blob size on every unselected format expansion", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/cube.fits", cube);
    const args = ["-format", "%s=%b;", "/cube.fits"];
    const expected = { exitCode: 0, stdout: "0=5760B;1=5760B;2=5760B;", stderr: "" };
    expect(runIdentifyCliSync(args, new Map([["/cube.fits", cube]]))).toEqual(expected);
    expect(await runIdentifyCli(args, { filesystem, cwd: "/" })).toEqual(expected);
});

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: flatten clears outside a smaller displacement
// map to transparent black; direct composite on an opaque destination uses black.

for (const operation of ["flatten", "composite"])
for (const compose of ["Displace", "Distort", "Over"])
for (const size of ["2x2", "4x3"])
it.each([8, 16])(`sync: ${operation} ${compose} ${size} map, depth=%s`, async depth => {
    const argv = operation === "flatten"
        ? ["-respect-parentheses", "-size", "4x3", "xc:red", "(", "-size", size, "xc:#808080", "-compose", compose, ")", "-flatten"]
        : ["-size", "4x3", "xc:red", "-size", size, "xc:#808080", "-compose", compose, "-composite"];
    argv.push("-depth", String(depth), "-endian", "MSB", "rgba:-");

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const expected = Array.from({ length: 12 }, (_, pixel) => {
        const inside = size === "4x3" || pixel % 4 < 2 && pixel < 8;
        return compose === "Over" ? inside ? [128, 128, 128, 255] : [255, 0, 0, 255]
            : inside ? [255, 0, 0, 255] : [0, 0, 0, operation === "flatten" ? 0 : 255];
    }).flat().flatMap(value => depth === 16 ? [value, value] : [value]);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.alloc(0);
    expect(output.toString("hex")).toBe(Buffer.from(expected).toString("hex"));
});

// ImageMagick 7.1.2-35 Q16-HDRI retains pixels above and left of the
// displaced canvas. Dots are transparent black; r is the original opaque red.
for (const operation of ["flatten", "composite"])
for (const compose of ["Displace", "Distort"])
for (const depth of [8, 16])
it.each([
    { offset: "+1+1", pixels: "rrrrrrr.rrr." },
    { offset: "+1+0", pixels: "rrr.rrr.r..." },
    { offset: "+0+1", pixels: "rrrrrr..rr.." },
    { offset: "+5+4", pixels: "rrrrrrrrrrrr" },
])(`sync: ${operation} ${compose} offset=$offset depth=${depth}`, ({ offset, pixels }) => {
    const argv = operation === "flatten"
        ? ["-respect-parentheses", "-size", "4x3", "xc:red", "(", "-size", "2x2", "xc:#808080",
            "-set", "page", offset, "-define", "compose:args=0x0", "-compose", compose, ")", "-flatten"]
        : ["-size", "4x3", "xc:red", "-alpha", "on", "-size", "2x2", "xc:#808080",
            "-define", "compose:args=0x0", "-compose", compose, "-geometry", offset, "-composite"];
    const result = runMagickCliSync([...argv, "-depth", String(depth), "-endian", "MSB", "rgba:-"], new Map());
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    const expected = [...pixels].flatMap(pixel => pixel === "r" ? [255, 0, 0, 255] : [0, 0, 0, 0])
        .flatMap(value => depth === 16 ? [value, value] : [value]);
    expect(Buffer.from(result.stdoutBytes!)).toEqual(Buffer.from(expected));
});

it.each(["Displace", "Distort"])("retained: %s preserves pixels before the offset map", async compose => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runMagickCli(["-size", "4x3", "xc:red", "-alpha", "on", "-size", "2x2", "xc:#808080",
        "-define", "compose:args=0x0", "-compose", compose, "-geometry", "+1+1", "-composite", "-depth", "8", "rgba:-"],
    { filesystem, cwd: "/" });
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("ff0000ff".repeat(7) + "00000000" + "ff0000ff".repeat(3) + "00000000");
});

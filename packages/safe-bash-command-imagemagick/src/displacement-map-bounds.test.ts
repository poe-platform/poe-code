import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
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
    { offset: "-7-5", pixels: "rrrrrrrrrrrr" },
    { offset: "-2+0", pixels: "rrrrrrrrrrrr" },
    { offset: "+0-2", pixels: "rrrrrrrrrrrr" },
    { offset: "+4+0", pixels: "rrrrrrrrrrrr" },
    { offset: "+0+3", pixels: "rrrrrrrrrrrr" },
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

// Both ImageMagick 7.1.2-35 and 7.1.2-38 preserve this coordinate image
// byte for byte when the map is wholly outside the destination. For partial
// overlap, assert only original pixels outside both recorded intermediate canvases.
for (const compose of ["Displace", "Distort"])
for (const scale of ["0x0", "2x1"])
for (const size of ["2x2", "6x4"])
for (const [left, top] of [[-7, -5], [-1, -1], [1, -1], [-1, 1]] as const)
it.each([false, true])(`${compose} ${size} map offset=${left},${top} scale=${scale}, retained=%s`, async retained => {
    const pixels = Buffer.from("141e0aff471e1bff7a1e2cffad1e3dff146121ff476132ff7a6143ffad6154ff14a438ff47a449ff7aa45affada46bff", "hex");
    const files = new Map([["/base.pam", Buffer.concat([
        Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels,
    ])], ["/map.pam", Buffer.from("50370a574944544820320a48454947485420320a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a00ff800055aa80aa55558055aa0080ff", "hex")]]);
    const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
    if (filesystem) {
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    }
    const result = await runMagickCli(["/base.pam", "(", "/map.pam", "-resize", `${size}!`, ")",
        "-interpolate", "Bilinear", "-virtual-pixel", "edge", "-define", `compose:args=${scale}`,
        "-compose", compose, "-geometry", `${left < 0 ? "" : "+"}${left}${top < 0 ? "" : "+"}${top}`, "-composite", "-depth", "8", "rgba:-"],
    filesystem ? { filesystem, cwd: "/" } : files);
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = Buffer.from(result.stdoutBytes!);
    expect(output.length).toBe(pixels.length);
    for (let pixel = 0; pixel < 12; pixel++) {
        const x = pixel % 4, y = Math.floor(pixel / 4);
        const width = size === "2x2" ? 4 : 6, height = size === "2x2" ? 3 : 4;
        if (left === -7 || x < left || y < top || x >= left + width || y >= top + height)
            expect(output.subarray(pixel * 4, pixel * 4 + 4), `pixel ${x},${y}`).toEqual(pixels.subarray(pixel * 4, pixel * 4 + 4));
    }
});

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

// Recorded ImageMagick 7.1.2-35 Q16-HDRI samples. Left clipping packs the
// intermediate row before applying the offset; transparent RGB is unspecified.
for (const scale of ["0x0", "2x1"])
for (const sample of [
    { size: "2x2", offset: "-1-1", expected: "000000000000000000000000ad1e3dff000000000000000000000000ad6154ff14a438ff47a449ff7aa45affada46bff" },
    { size: "2x2", offset: "-1+1", expected: "141e0aff471e1bff7a1e2cffad1e3dff000000000000000000000000ad6154ff000000000000000000000000ada46bff" },
    { size: "6x4", offset: "-1+1", expected: scale === "0x0"
        ? "141e0aff471e1bff7a1e2cffad1e3dff61a4520061a452aa61a45200ad6154ff61a4525561a452ff61a45255ada46bff"
        : "141e0aff471e1bff7a1e2cffad1e3dff82a45d00ad8360aa14a43800ad6154ffada46b5514a438ff3ea44655ada46bff" },
])
it.each([false, true])(`Distort left-clipped ${sample.size} map offset=${sample.offset} scale=${scale}, retained=%s`, async retained => {
    const files = new Map([
        ["/base.pam", Buffer.concat([
            Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            Buffer.from("141e0aff471e1bff7a1e2cffad1e3dff146121ff476132ff7a6143ffad6154ff14a438ff47a449ff7aa45affada46bff", "hex"),
        ])],
        ["/map.pam", Buffer.concat([
            Buffer.from(`P7\nWIDTH ${sample.size === "2x2" ? 2 : 6}\nHEIGHT ${sample.size === "2x2" ? 2 : 4}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
            Buffer.from(sample.size === "2x2" ? "00ff800055aa80aa55558055aa0080ff"
                : "00ff800055aa80aaaa558000ff0080aa00ff800055aa80aa55558055aa0080ffffff805500aa80ff55558055aa0080ffaaff80aaffaa8000005580aa55008000aaff80aaffaa8000ff5580ff0000805555ff80ffaaaa8055ff5580ff00008055", "hex"),
        ])],
    ]);
    const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
    if (filesystem) {
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    }
    const result = await runMagickCli(["/base.pam", "/map.pam", "-interpolate", "Bilinear", "-virtual-pixel", "edge",
        "-define", `compose:args=${scale}`, "-compose", "Distort", "-geometry", sample.offset, "-composite", "-depth", "8", "rgba:-"],
    filesystem ? { filesystem, cwd: "/" } : files);
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = Buffer.from(result.stdoutBytes!), expected = Buffer.from(sample.expected, "hex");
    expect(output.length).toBe(expected.length);
    for (let pixel = 0; pixel < expected.length; pixel += 4) {
        expect(output[pixel + 3], `alpha at pixel ${pixel / 4}`).toBe(expected[pixel + 3]);
        if (expected[pixel + 3]) expect(output.subarray(pixel, pixel + 3), `color at pixel ${pixel / 4}`).toEqual(expected.subarray(pixel, pixel + 3));
    }
});

// Recorded ImageMagick 7.1.2-35 Q16-HDRI samples. A clipped source column
// advances the map pointer without advancing the intermediate write position.
// Compare every alpha and visible RGB; hidden RGB in this reference is unstable.
for (const retained of [false, true])
it.each([
    { size: "2x2", scale: "0x0", offset: "-1-1", expected: "000000000000000000000000ad1e3dff000000000000000000000000ad6154ff14a438ff47a449ff7aa45affada46bff" },
    { size: "2x2", scale: "0x0", offset: "-1+1", expected: "141e0aff471e1bff7a1e2cffad1e3dff000000000000000000000000ad6154ff000000000000000000000000ada46bff" },
    { size: "2x2", scale: "2x1", offset: "-1-1", expected: "000000000000000000000000ad1e3dff000000000000000000000000ad6154ff14a438ff47a449ff7aa45affada46bff" },
    { size: "2x2", scale: "2x1", offset: "-1+1", expected: "141e0aff471e1bff7a1e2cffad1e3dff000000000000000000000000ad6154ff000000000000000000000000ada46bff" },
    { size: "6x4", scale: "0x0", offset: "-1+1", expected: "141e0aff471e1bff7a1e2cffad1e3dff476132007a6143aaad615400ad6154ff47a449557aa45affada46b55ada46bff" },
    { size: "6x4", scale: "2x1", offset: "-1+1", expected: "141e0aff471e1bff7a1e2cffad1e3dff694b3600ad1e3daa47a44900ad6154ffada46b5514a438ff8b8e5855ada46bff" },
])(`Displace left-clipped $size map offset=$offset scale=$scale, retained=${retained}`, async ({ size, scale, offset, expected }) => {
    const files = new Map([
        ["/base.pam", Buffer.from("50370a574944544820340a48454947485420330a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a141e0aff471e1bff7a1e2cffad1e3dff146121ff476132ff7a6143ffad6154ff14a438ff47a449ff7aa45affada46bff", "hex")],
        ["/map.pam", Buffer.from(size === "2x2"
            ? "50370a574944544820320a48454947485420320a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a00ff800055aa80aa55558055aa0080ff"
            : "50370a574944544820360a48454947485420340a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a00ff800055aa80aaaa558000ff0080aa00ff800055aa80aa55558055aa0080ffffff805500aa80ff55558055aa0080ffaaff80aaffaa8000005580aa55008000aaff80aaffaa8000ff5580ff0000805555ff80ffaaaa8055ff5580ff00008055", "hex")],
    ]);
    const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
    if (filesystem) {
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    }
    const result = await runMagickCli(["/base.pam", "/map.pam", "-interpolate", "Bilinear", "-virtual-pixel", "edge",
        "-define", `compose:args=${scale}`, "-compose", "Displace", "-geometry", offset, "-composite", "-depth", "8", "rgba:-"],
    filesystem ? { filesystem, cwd: "/" } : files);
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = Buffer.from(result.stdoutBytes!);
    const reference = Buffer.from(expected, "hex");
    expect(output.length).toBe(reference.length);
    for (let pixel = 0; pixel < reference.length; pixel += 4) {
        expect(output[pixel + 3], `alpha at pixel ${pixel / 4}`).toBe(reference[pixel + 3]);
        if (reference[pixel + 3])
            expect(output.subarray(pixel, pixel + 3), `RGB at pixel ${pixel / 4}`).toEqual(reference.subarray(pixel, pixel + 3));
    }
});

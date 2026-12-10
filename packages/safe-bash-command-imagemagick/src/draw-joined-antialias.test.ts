import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: x=6..19 on row 22 of a 40x40 white canvas.
for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const width of [1, 2])
for (const switches of [[], ["+antialias"], ["+antialias", "-antialias"]])
it.each([
    { draw: "line 5,35 20,5", hashes: [
        "ef7deeca775ecef8d752b4f76a274cdd30f4e6c053d892d2d5d696e90b135a28",
        "585c583a9f132d21aaee429d7e53c0030ebbcf455be955cbc69cdb35f935dfae",
        "0eb91fdbe2d9db25e642e469ddb0b5202d16bf3b2c70436c9c9d0e360f5db55f",
        "5ef298d6f1a0962637f60b1f9429965ace83e15c3c96a97644b252f0a4041585"
    ] },
    { draw: "polyline 5,35 20,5", hashes: [
        "ef7deeca775ecef8d752b4f76a274cdd30f4e6c053d892d2d5d696e90b135a28",
        "585c583a9f132d21aaee429d7e53c0030ebbcf455be955cbc69cdb35f935dfae",
        "0eb91fdbe2d9db25e642e469ddb0b5202d16bf3b2c70436c9c9d0e360f5db55f",
        "5ef298d6f1a0962637f60b1f9429965ace83e15c3c96a97644b252f0a4041585"
    ] },
    { draw: "polyline 5,35 20,5 35,35", hashes: [
        "2be39ba7068b7a17bc991372006b08a8137174107ad8cce416fae54d1775b288",
        "9daa723bd68441b0b3f24aff83d13c459fdd110958a6a22819b6b856fcdbf33a",
        "60b2daf7eacab5340a4dccc431572066efd8913278dda9cd484a8b2761849b2a",
        "0e97a4fef42aa7e5898a05aff35f29943402ec4297ec4b7ca75c7d1c6d3b2e08"
    ] },
    { draw: "polygon 5,35 20,5 35,35", hashes: [
        "b998d2e6f3a114fd0d79f46cdc9776c0a785f4881a1d64551b5d58bdf7af1c6d",
        "5fcb3ecaa252c39ad51609550f8923ba2fbc7ea43ad7d75c2f46fcec1a5cd84f",
        "2a036513be96710af0173c4fc8d797e843f2bc90fd6f4d6d0dc98ea3ec41e915",
        "992ee98ac6ecd570f866ef3a0d3bf83415e10683669680f0d4717ec6df2a9a7d"
    ] },
    { draw: "path 'M 5,35 L 20,5 L 35,35'", hashes: [
        "2be39ba7068b7a17bc991372006b08a8137174107ad8cce416fae54d1775b288",
        "9daa723bd68441b0b3f24aff83d13c459fdd110958a6a22819b6b856fcdbf33a",
        "60b2daf7eacab5340a4dccc431572066efd8913278dda9cd484a8b2761849b2a",
        "0e97a4fef42aa7e5898a05aff35f29943402ec4297ec4b7ca75c7d1c6d3b2e08"
    ] },
    { draw: "circle 20,20 20,8", hashes: [
        "3c3d12a4feea93e76c1ea7a9ad9d8dfbde75e3ef5880100597d8d624c9355b62",
        "38d821d074160a2af769b202c74b8b2b7d8f57fd973aad7eece5c962028e05ed",
        "8ce0d986e18c37b112070b62e32e8844a96f674f03b4f24d56ae04725de3a726",
        "55f39135d32b2a78442540063bb8ca30a05c082c5a0771483c9b7e5fe7ab3079"
    ] },
    { draw: "ellipse 20,20 12,12 0,360", hashes: [
        "3c3d12a4feea93e76c1ea7a9ad9d8dfbde75e3ef5880100597d8d624c9355b62",
        "38d821d074160a2af769b202c74b8b2b7d8f57fd973aad7eece5c962028e05ed",
        "8ce0d986e18c37b112070b62e32e8844a96f674f03b4f24d56ae04725de3a726",
        "55f39135d32b2a78442540063bb8ca30a05c082c5a0771483c9b7e5fe7ab3079"
    ] }
])(`${mode}, width ${width}, ${switches.join(" ")}: antialiased $draw`, async ({ draw, hashes }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const args = ["-size", "40x40", "xc:white", "-fill", "none", "-stroke", "black", "-strokewidth", String(width),
        ...switches, "-draw", draw, "-depth", "8", "gray:out.gray"];
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } },
    }) : mode === "sync" ? runConvertCliSync(args, files)
        : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, JSON.stringify(result) + Buffer.concat(stderr).toString()).toBe(0);
    const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.gray") : files.get("out.gray")!;
    const curve = draw.startsWith("circle") || draw.startsWith("ellipse");
    const antialiased = curve
        ? width === 1 ? "ffff00d0ffffffffffffffffffff" : "ffa40022ffffffffffffffffffff"
        : width === 1 ? "ffffffffff5b5bffffffffffffff" : "ffffffffd40000d4ffffffffffff";
    const expected = Buffer.from(antialiased, "hex");
    if (switches.at(-1) === "+antialias") for (let i = 0; i < expected.length; i++) expected[i] = expected[i]! <= 170 ? 0 : 255;
    expect(Buffer.from(bytes.subarray(22 * 40 + 6, 22 * 40 + 20))).toEqual(expected);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(hashes[(switches.at(-1) === "+antialias" ? 2 : 0) + width - 1]);
});

for (const draw of ["polyline 5,35 20,5 35,35", "circle 20,20 20,8", "ellipse 20,20 12,12 0,360", "path 'M 5,35 L 20,5 M 30,10 L 35,35'"])
it(`blends translucent ${draw} once per pixel`, async () => {
    const result = await runConvertCli(["-size", "40x40", "xc:none", "-fill", "none", "-stroke", "rgba(0,0,0,0.5)",
        "-strokewidth", "2", "-draw", draw, "-depth", "8", "rgba:-"], new Map());
    expect(result.exitCode).toBe(0);
    const alpha = result.stdoutBytes!.filter((_, i) => i % 4 === 3);
    expect(Math.max(...alpha)).toBe(128);
    expect(alpha.some(value => value > 0 && value < 128)).toBe(true);
    if (draw.startsWith("path")) expect(alpha[8 * 40 + 25]).toBe(0);
});

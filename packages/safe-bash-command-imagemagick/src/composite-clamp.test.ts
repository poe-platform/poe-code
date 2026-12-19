import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-38 Q16-HDRI outputs, including partially transparent pixels.
const cases = [
    { alpha: false, compose: "Plus", evaluate: "subtract", clamped: "cc59ccff45cc09ffcc7759ff09ccccffcc00b1ffcc9fccff", unclamped: "f959ffff45ef09ffff7759ff09fff9ffff00b1ffd19fe5ff" },
    { alpha: false, compose: "MinusSrc", evaluate: "add", clamped: "9733b5ff33a133ff333d6fff339233ffe2334fff335183ff", unclamped: "9700b5ff0ba11fff1f3d6fff009200ffe2014fff005183ff" },
    { alpha: true, compose: "Plus", evaluate: "subtract", clamped: "cc59cccc1d7500cc5f0c008d00b540cccc007fccb3638bcc", unclamped: "f959ffcc1d7500cc5f0c008d00b540ccf4007fccb3638bcc" },
    { alpha: true, compose: "MinusSrc", evaluate: "add", clamped: "9733b5ff4aa53effcb776bd333ff5bffff3381ff506f8dff", unclamped: "9700b5ff4aa53effcb776bd32aff5bffff1a81ff506f8dff" },
];

for (const retained of [false, true])
for (const clamp of [undefined, "true", "false"])
it.each(cases)(`retained=${retained}, compose:clamp=${clamp}: $compose, alpha=$alpha`, async ({ alpha, compose, evaluate, clamped, unclamped }) => {
    const files = new Map<string, Uint8Array>();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [name, pixels] of [
        ["dst", alpha ? "c828dcff28c81480b45a644000ff50c0ff0080ff3c78b480" : "c828dc28c814b45a6400ff50ff00803c78b4"],
        ["src", alpha ? "64645aff505a28c0c85028803ca0dc4050326480c85a64ff" : "64645a505a28c850283ca0dc503264c85a64"],
    ]) {
        const bytes = Buffer.concat([Buffer.from(`P7\nWIDTH 3\nHEIGHT 2\nDEPTH ${alpha ? 4 : 3}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`), Buffer.from(pixels!, "hex")]);
        files.set(`/${name}.pam`, bytes);
        if (retained) await writeFuseFile(fs, `/${name}.pam`, bytes);
    }
    const args = ["/dst.pam", "/src.pam", ...(clamp === undefined ? [] : ["-define", `compose:clamp=${clamp}`]),
        "-compose", compose, "-composite", "-evaluate", evaluate, "20%", "-depth", "8", "rgba:/out.raw"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(clamp === "false" ? unclamped : clamped);
});

for (const retained of [false, true])
it.each([
    { name: "layer compositor", settings: ["-define", "compose:clamp=false"], layers: true, expected: "f959ffff" },
    { name: "selected channel", settings: ["-define", "compose:clamp=false", "-channel", "R"], expected: "f928dcff" },
    { name: "reset definition", settings: ["-define", "compose:clamp=false", "+define", "compose:clamp"], expected: "cc59ccff" },
    { name: "option setting", settings: ["-set", "option:compose:clamp", "false"], expected: "f959ffff" },
    { name: "false spelling", settings: ["-define", "compose:clamp=off"], expected: "f959ffff" },
    { name: "true spelling", settings: ["-define", "compose:clamp=ON"], expected: "cc59ccff" },
    { name: "export clipping", settings: ["-define", "compose:clamp=false"], exportOnly: true, expected: "ff8cffff" },
])(`retained=${retained}: $name`, async ({ settings, layers, exportOnly, expected }) => {
    const files = new Map<string, Uint8Array>();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["xc:#c828dc", ...(layers ? ["null:"] : []), "xc:#64645a", ...settings, "-compose", "Plus",
        ...(layers ? ["-layers", "Composite"] : ["-composite"]), ...(exportOnly ? [] : ["-evaluate", "subtract", "20%"]),
        "-depth", "8", "rgba:/out.raw"];
    expect(retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});

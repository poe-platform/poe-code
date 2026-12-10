import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Copy premultiplies only when the source crosses the canvas.
for (const route of ["command", "retained", "buffered", "sync"] as const)
for (const alpha of [false, true])
for (const subcommand of [false, true])
it.each([
    { size: [2, 1], geometry: "+0+0", compose: "Copy", color: [0, 0, 255, 128], hex: "00008080" },
    { size: [1, 2], geometry: "+0+0", compose: "Copy", color: [0, 0, 255, 128], hex: "00008080" },
    { size: [2, 1], geometry: "-1+0", compose: "Copy", color: [0, 0, 255, 128], hex: "00008080" },
    { size: [1, 2], geometry: "+0-1", compose: "Copy", color: [0, 0, 255, 128], hex: "00008080" },
    { size: [1, 1], geometry: "+0+0", compose: "Copy", color: [0, 0, 255, 128], hex: "0000ff80" },
    { size: [2, 1], geometry: "+0+0", compose: "Src", color: [0, 0, 255, 128], hex: "0000ff80" },
    { size: [2, 1], geometry: "+0+0", compose: "Over", color: [0, 0, 255, 128], hex: "7f0080ff" },
    { size: [2, 1], geometry: "+0+0", compose: "Copy", color: [255, 0, 0, 255], hex: "ff0000ff" },
    { size: [2, 1], geometry: "+0+0", compose: "Copy", color: [0, 255, 0, 0], hex: "00000000" }
] as const)(`${route}, alpha=${alpha}, subcommand=${subcommand}: $compose $size $geometry $color`, async ({ size, geometry, compose, color, hex }) => {
    const [width, height] = size;
    const files = new Map<string, Uint8Array>([
        ["/base.ppm", Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([255, 0, 0])])],
        ["/overlay.pam", Buffer.concat([
            Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
            Buffer.from(Array.from({ length: width * height }, () => color).flat())
        ])]
    ]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const base = ["(", "/base.ppm", ...(alpha ? ["-alpha", "set"] : []), ")"];
    const settings = ["-geometry", geometry, "-compose", compose];
    const argv = [...(subcommand ? ["composite", "/overlay.pam", ...base, ...settings]
        : [...base, "/overlay.pam", ...settings, "-composite"]), "-depth", "8", "/out.png"];
    const argumentValues = createCommandArguments(argv);
    const result = route === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
    }) : route === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    const bytes = route === "command" || route === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    const output = decodeImage(bytes);
    expect(Buffer.from(output.data).toString("hex")).toBe(alpha ? hex : hex.slice(0, 6) + "ff");
});

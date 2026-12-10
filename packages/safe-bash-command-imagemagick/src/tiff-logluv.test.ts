import { type FuseFileSystem, createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
const fixtures: { name: string; base64: string; width: number; height: number; rgba: number[] }[] = JSON.parse(readFileSync(new URL("../../image-ast/src/fixtures/tiff/logluv.json", import.meta.url), "utf8"));

async function command(args: string[], filesystem: FuseFileSystem) {
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
}

// Original: ghostpdl aa5e4d93, tiff/test/images/logluv-3c-16b.tiff (SHA256
// a042e969b1f6ee47703e5187bdac782510023906cd99fdb81ad41e510f4c457d).
// Color fixtures independently encode literal and repeated byte planes, including
// negative signed LogL. Expected RGBA was captured from native ImageMagick/libtiff.
for (const mode of ["sync", "buffered", "retained", "command"] as const) {
    for (const fixture of fixtures) it(`identifies and converts SGILog ${fixture.name} (${mode})`, async () => {
        const input = Buffer.from(fixture.base64, "base64"), files = new Map([["/in.tif", input as Uint8Array]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", input);
        const run = (args: string[]) => mode === "command" ? command(args, filesystem) : mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(await run(["identify", "-format", "%wx%h %C", "/in.tif"])).toMatchObject({ exitCode: 0, stdout: `${fixture.width}x${fixture.height} RLE`, stderr: "" });
        expect(await run(["/in.tif", "/out.png"])).toMatchObject({ exitCode: 0, stderr: "" });
        const output = decodeImage((mode === "retained" || mode === "command") ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([fixture.width, fixture.height]);
        expect([...output.data]).toEqual(fixture.rgba);
    });
    for (const bad of ["literal", "repeat", "short-strip", "missing-count"] as const) it(`rejects SGILog ${bad} atomically (${mode})`, async () => {
        const input = Buffer.from(fixtures[0]!.base64, "base64");
        if (bad === "literal") input[8] = 2; // Literal crosses its one-pixel row.
        else if (bad === "repeat") input[8] = 128; // Repeat has at least two pixels.
        else if (bad === "missing-count") new DataView(input.buffer, input.byteOffset).setUint16(16 + 2 + 8 * 12, 65000, true);
        else new DataView(input.buffer, input.byteOffset).setUint32(16 + 2 + 8 * 12 + 8, 7, true);
        const keep = new TextEncoder().encode("UNCHANGED"), files = new Map<string, Uint8Array>([["/in.tif", input], ["/out.png", keep]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", input);
        await writeFuseFile(filesystem, "/out.png", keep);
        const args = ["/in.tif", "/out.png"];
        const result = mode === "command" ? await command(args, filesystem) : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("SGILog");
        expect((mode === "retained" || mode === "command") ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")).toEqual(keep);
    });
}

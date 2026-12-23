import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/truncated_exif_dpi.jpg.
// SHA256 a6351a82158ed52b8539a68f8879acf5cef14137b30df2fe2994a360afc5c7e4.
// Native ImageMagick converts this white 480x640 raster despite its seven-byte TIFF header.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/truncated-exif-dpi.jpg", import.meta.url)));
// Remove only the EXIF APP1 at offset 20 (marker + length + 13 payload bytes).
const withoutExif = new Uint8Array(Buffer.concat([jpeg.subarray(0, 20), jpeg.subarray(37)]));
const icc = jpeg.slice(113, 2105);
const white = Buffer.alloc(480 * 640 * 4, 255);

it("keeps the original raster and ICC when removing only the malformed EXIF segment", () => {
  expect(createHash("sha256").update(icc).digest("hex")).toBe("49429d4dd70f439f6fa47a298e5ffbd280375d2cbd18708b1e05a34aafe5d219");
  for (const input of [jpeg, withoutExif]) {
    const image = decodeImage(input);
    expect(image).toMatchObject({ width: 480, height: 640, depth: "uchar", icc });
    expect(image.orientation).toBeUndefined();
    expect(Buffer.from(image.data).equals(white)).toBe(true);
  }
});

for (const mode of ["sync", "async", "command"] as const) {
  it.each(["plain", "strip", "removed", "invalid"])(`converts with truncated optional EXIF: %s (${mode})`, async control => {
    const input = control === "removed" ? withoutExif : control === "invalid" ? jpeg.slice(0, 100) : jpeg;
    const unchanged = new TextEncoder().encode("UNCHANGED");
    const files = new Map([["/in.jpg", input], ["/out.png", unchanged]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.jpg", input); await writeFuseFile(fs, "/out.png", unchanged);
    const argv = ["/in.jpg", ...(control === "strip" ? ["-strip"] : []), "PNG24:/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} }
    }) : mode === "sync" ? runMagickCliSync(argv, files) : await runMagickCli(argv, files);
    expect(result.exitCode).toBe(control === "invalid" ? 1 : 0);
    const bytes = mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    if (control === "invalid") { expect(bytes).toEqual(unchanged); return; }
    const output = decodeImage(bytes);
    expect(output).toMatchObject({ width: 480, height: 640 });
    expect(Buffer.from(output.data).equals(white)).toBe(true);
    expect(output.icc).toEqual(control === "strip" ? undefined : icc);
    // PNG readers ignore headers shorter than eight bytes; inspect the stored
    // chunk independently to ensure the opaque profile was not rewritten.
    let exif: Uint8Array | undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 8; at < bytes.length;) {
      const length = view.getUint32(at);
      if (new TextDecoder().decode(bytes.subarray(at + 4, at + 8)) === "eXIf") exif = bytes.slice(at + 8, at + 8 + length);
      at += length + 12;
    }
    expect(exif).toEqual(control === "plain" ? jpeg.slice(30, 37) : undefined);
    expect(output.orientation).toBeUndefined();
  });

  it(`identifies the image without fabricating EXIF values (${mode})`, async () => {
    const files = new Map([["/in.jpg", jpeg]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.jpg", jpeg);
    const argv = ["-format", "%w|%h|%z|%x|%y|%[orientation]", "/in.jpg"];
    let stdout = "", stderr = "";
    const result = mode === "command" ? {
      ...await createIdentifyCommand().execute({
        command: "identify", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async text => { stdout += new TextDecoder().decode(text); } }, stderr: { write: async text => { stderr += new TextDecoder().decode(text); } }
      }), stdout, stderr
    } : mode === "sync" ? runIdentifyCliSync(argv, files) : await runIdentifyCli(argv, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "480|640|8|72|72|Undefined", stderr: "" });
  });
}

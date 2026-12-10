import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, vcl/qa/cppunit/data/Exif1_090CW.jpg.
// SHA256 7f3905318dcd1d92cd2433012a43ef29a4ec4b7af8815d55e7d294b8fcf36efd.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-dimensions.jpg", import.meta.url)));
for (const mode of ["sync", "async", "command"] as const) for (const format of ["png", "jpg", "webp"]) {
  it.each([
    { args: [], width: 11, height: 21 },
    { args: ["-auto-orient"], width: 21, height: 11 },
    { args: ["-resize", "22x42!"], width: 22, height: 42 },
    { args: ["-crop", "5x7+0+0"], width: 5, height: 7 },
    { args: ["-auto-orient", "-strip"], width: 21, height: 11 }
  ])(`writes embedded dimensions after $args (${mode}/${format})`, async ({ args, width, height }) => {
    const files = new Map([["/in.jpg", jpeg]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.jpg", jpeg);
    const path = `/out.${format}`, argv = ["/in.jpg", ...args, path];
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} }
    }) : mode === "sync" ? runMagickCliSync(argv, files) : await runMagickCli(argv, files);
    expect(result.exitCode).toBe(0);
    const output = decodeImage(mode === "command" ? await readFuseFile(fs, path) : files.get(path)!);
    expect(output).toMatchObject({ width, height });
    if (args.includes("-strip")) { expect(output.exif).toBeUndefined(); return; }
    const original = decodeImage(jpeg).exif!, exif = output.exif!;
    const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength);
    const little = exif[0] === 73;
    const values = new Map<number, number>();
    const restored = exif.slice();
    const read = (offset: number) => {
      for (let i = 0; i < view.getUint16(offset, little); i++) {
        const entry = offset + 2 + i * 12, tag = view.getUint16(entry, little);
        const value = view.getUint16(entry + 2, little) === 3 ? view.getUint16(entry + 8, little) : view.getUint32(entry + 8, little);
        values.set(tag, value);
        if ([256, 257, 274, 0xa002, 0xa003].includes(tag)) restored.set(original.subarray(entry, entry + 12), entry);
      }
    };
    read(view.getUint32(4, little)); read(values.get(0x8769)!);
    expect([values.get(256), values.get(257), values.get(0xa002), values.get(0xa003)]).toEqual([width, height, width, height]);
    expect(exif.length).toBe(original.length);
    // All unrelated metadata bytes, offsets, byte order and resolution stay unchanged.
    expect(restored).toEqual(original);
  });
}

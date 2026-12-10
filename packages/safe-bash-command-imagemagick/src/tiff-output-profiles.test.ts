import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow Tests/images/invalid-exif-without-x-resolution.jpg at
// 9990410f002fe8e8667511e53f7454d71cb8fbda.
const input = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/tiff/profiles.jpg", import.meta.url)));
const metadata = readImageMetadata(input);
function profiles(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
  const directory = view.getUint32(4, little), result = new Map<number, Uint8Array>();
  for (let i = 0; i < view.getUint16(directory, little); i++) {
    const at = directory + 2 + i * 12, tag = view.getUint16(at, little);
    if (![700, 33723, 34377].includes(tag)) continue;
    const count = view.getUint32(at + 4, little), start = count <= 4 ? at + 8 : view.getUint32(at + 8, little);
    result.set(tag, bytes.slice(start, start + count));
  }
  return result;
}
const variants = [[], ["-filter", "point", "-resize", "50%"], ["-strip"], ["+profile", "xmp"], ["+profile", "iptc"], ["+profile", "8bim"], ["+profile", "*"]];
const nativeOutputs = variants.map(options => {
  const result = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", ...options, "tiff:-"], { input });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return new Uint8Array(result.stdout);
});

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`preserves TIFF profiles through conversion, PNG and removal (${mode})`, async () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("b7960b314cfcd89549e9e7546c1d1c47305d8f041e9d49764d32c145bcfd7a5a");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/input.jpg", input]]);
    await writeFuseFile(fs, "/input.jpg", input);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      let stderr = "";
      const result = await createMagickCommand().execute({ command: "magick", args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      return { ...result, stderr };
    };
    const read = (name: string) => mode === "retained" || mode === "command" ? readFuseFile(fs, name) : files.get(name)!;
    expect(await run(["/input.jpg", "/input.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    for (const source of ["/input.jpg", "/input.png"]) for (const [index, options] of variants.entries()) {
      expect(await run([source, ...options, "/output.tif"])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = await read("/output.tif"), actual = profiles(output), expected = profiles(nativeOutputs[index]!);
      for (const tag of [700, 34377]) expect(actual.get(tag)).toEqual(expected.get(tag));
      // Native libtiff pads IPTC to a four-byte boundary; IIM content is unchanged.
      expect(actual.get(33723)).toEqual(expected.get(33723)?.subarray(0, metadata.iptc!.length));
      expect(Buffer.from(decodeImage(output).data).equals(Buffer.from(decodeImage(nativeOutputs[index]!).data)), `${source} ${options.join(" ")} pixels`).toBe(true);
      if (!options.length) {
        expect(actual.get(700)).toEqual(metadata.xmp);
        expect(actual.get(34377)).toEqual(metadata.photoshop);
        const reopened = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["-", "xmp:-"], { input: output });
        expect(reopened.status, reopened.stderr.toString()).toBe(0);
        expect(new Uint8Array(reopened.stdout)).toEqual(metadata.xmp);
      }
    }
    expect(await read("/input.jpg")).toEqual(input);
  });
}

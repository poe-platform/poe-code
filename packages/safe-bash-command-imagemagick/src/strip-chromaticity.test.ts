import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ArtifexSoftware/ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e,
// libpng/contrib/testpngs/gray-alpha-16-1.8.png (libpng license).
const source = readFileSync(new URL("./fixtures/strip-chromaticity.png", import.meta.url));
function chunks(png: Uint8Array): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let offset = 8; offset + 12 <= png.length; offset += view.getUint32(offset) + 12) {
    result.set(String.fromCharCode(...png.subarray(offset + 4, offset + 8)),
      png.subarray(offset + 8, offset + 8 + view.getUint32(offset)));
  }
  return result;
}

it("pins the original grayscale alpha 16-bit fixture", () => {
  expect(createHash("sha256").update(source).digest("hex"))
    .toBe("5f13d6371db68d41d3564465cb7fa781585966c27bf53ffddfbbba67ff6f33ce");
});

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const chromaticity of ["original", "modified", "absent"])
it.each([[], ["-strip"], ["-define", "png:exclude-chunk=cHRM"],
  ["-strip", "-gamma", "2"], ["-strip", "-colorspace", "RGB"]])(
  `${mode} preserves pixels and strips ${chromaticity} chromaticity with %j`, async (...options: string[]) => {
    let input = Buffer.from(source);
    const payload = chunks(input).get("cHRM")!;
    const offset = payload.byteOffset - input.byteOffset - 8;
    if (chromaticity === "absent") input = Buffer.concat([input.subarray(0, offset), input.subarray(offset + 44)]);
    if (chromaticity === "modified") {
      input.writeUInt32BE(63000, offset + 16);
      input.writeUInt32BE(34000, offset + 20);
      input.writeUInt32BE(crc32(input.subarray(offset + 4, offset + 40)), offset + 40);
    }
    const original = Buffer.from(input);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>([["/input.png", input]]);
    await writeFuseFile(fs, "/input.png", input);
    const args = ["/input.png", ...options, "-write", "/intermediate.png", "/output-%d.png"];
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }) : mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    for (const path of ["/intermediate.png", "/output-0.png"]) {
      const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!;
      const metadata = chunks(output);
      const expectedChromaticity = options.length ? undefined : chunks(input).get("cHRM");
      if (expectedChromaticity) expect(Array.from(metadata.get("cHRM")!)).toEqual(Array.from(expectedChromaticity));
      else expect(metadata.has("cHRM")).toBe(false);
      if (options.includes("-strip")) {
        for (const name of ["gAMA", "tEXt", "iTXt", "zTXt"]) expect(metadata.has(name), name).toBe(false);
      }
      const decoded = decodeImage(output);
      expect(decoded.depth).toBe("ushort");
      expect([decoded.width, decoded.height]).toEqual([256, 256]);
      const samples = decoded.data16!;
      const bytes = Buffer.alloc(samples.length * 2);
      samples.forEach((value, index) => bytes.writeUInt16LE(value, index * 2));
      // Native ImageMagick 7.1.2-31 Q16-HDRI RGBA16 little-endian sample hashes, including alpha.
      const expected = options.includes("-gamma") ? "e90d5c7bffc979e913dd359a7d1eeba42f1def0e4454ef808963bd4886141dc0"
        : options.includes("-colorspace") ? "6ea45814e816e4e10ca1dddeebf7aea00b7fba9c9539466991008f98bea86d6c" : "912eefc7fdaef986d74e7cbc699972a703d6fecf2c81c8588d3269174c732cd8";
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected);
    }
    expect(input).toEqual(original);
  });

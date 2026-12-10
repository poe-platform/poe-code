import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow flower2.webp at 9990410f002fe8e8667511e53f7454d71cb8fbda.
const webp = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/webp-xmp.webp", import.meta.url)));
function chunks(bytes: Uint8Array) {
  const result = new Map<string, Uint8Array>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(4, true)).toBe(bytes.length - 8);
  let at = 12;
  while (at < bytes.length) {
    const length = view.getUint32(at + 4, true);
    result.set(new TextDecoder().decode(bytes.subarray(at, at + 4)), bytes.slice(at + 8, at + 8 + length));
    if (length & 1) expect(bytes[at + 8 + length]).toBe(0);
    at += 8 + length + (length & 1);
  }
  expect(at).toBe(bytes.length);
  return result;
}
const originalChunks = chunks(webp);
const xmp = originalChunks.get("XMP ")!;
const edited = webp.slice();
const dateAt = Buffer.from(edited).indexOf("2013-07-04T17:23:10-03:00", edited.length - xmp.length - 1);
edited.set(new TextEncoder().encode("2023"), dateAt);
const removed = webp.slice(0, webp.length - 8 - xmp.length - (xmp.length & 1));
new DataView(removed.buffer).setUint32(4, removed.length - 8, true);
removed[20] = removed[20]! & ~4;
const pixels = decodeImage(removed);
const png = encodeImage({ ...pixels, xmp }, { format: "png" }).data;

it("pins the real WebP fixture and its edited provenance control", () => {
  expect(createHash("sha256").update(webp).digest("hex")).toBe("94d4f2deeb5d8b04d4aaf1173a34647e6743ecc7076987f7eb98522522b78846");
  expect(dateAt).toBeGreaterThan(0);
  expect(xmp.length).toBe(3467);
  const output = encodeImage(decodeImage(webp), { format: "webp", lossless: true }).data;
  expect(chunks(output).get("XMP ")).toEqual(xmp);
  expect(Buffer.from(decodeImage(output).data).equals(Buffer.from(pixels.data))).toBe(true);
});
for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`preserves WebP provenance through ImageMagick (${mode})`, async () => {
    for (const input of [webp, edited, png, removed]) {
      const expected = input === removed ? undefined : input === edited ? chunks(edited).get("XMP ") : xmp;
      const before = input.slice();
      const files = new Map<string, Uint8Array>([["/input", input]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input", input);
      const run = async (args: string[]) => {
        if (mode === "sync") return runMagickCliSync(args, files);
        if (mode !== "command") return runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        let stdout = "", stderr = "";
        const result = await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
          stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } }
        });
        return { exitCode: result.exitCode, stdout, stderr };
      };
      for (const ping of [[], ["-ping"]]) {
        const result = await run(["identify", ...ping, "-format", "%[profiles]", "/input"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout.includes("xmp")).toBe(expected !== undefined);
      }
      for (const [extension, options] of [["webp", []], ["webp", ["-define", "webp:lossless=true"]], ["png", []], ["jpg", []], ["webp", ["-strip"]]] as const) {
        const path = `/output.${extension}`;
        expect(await run(["/input", "-crop", "1x1+0+0", "+repage", ...options, path])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = (mode === "retained" || mode === "command") ? await readFuseFile(fs, path) : files.get(path)!;
        const metadata = readImageMetadata(output), stripped = options[0] === "-strip";
        expect(metadata.xmp).toEqual(stripped ? undefined : expected);
        expect(metadata.icc).toEqual(stripped ? undefined : pixels.icc);
        expect(metadata.exif !== undefined).toBe(!stripped);
        if (extension === "webp") {
          const parts = chunks(output);
          expect(parts.get("XMP ")).toEqual(stripped ? undefined : expected);
          expect((parts.get("VP8X")?.[0] ?? 0) & 4).toBe(!stripped && expected ? 4 : 0);
        }
        if (extension === "png" || options[1] === "webp:lossless=true") expect(Buffer.from(decodeImage(output).data).equals(Buffer.from(pixels.data.subarray(0, 4)))).toBe(true);
      }
      expect(Buffer.from(input).equals(Buffer.from(before))).toBe(true);
    }
  });
}

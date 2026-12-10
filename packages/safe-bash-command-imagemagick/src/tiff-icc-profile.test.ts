import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/hopper.iccprofile.tif", import.meta.url));
const profile = Uint8Array.from(input.subarray(204, 3348));
const pixels = Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => i % 4 === 3 ? 255 : input[3348 + Math.floor(i / 4) * 3 + i % 4]!);

const type7 = Uint8Array.from(input);
const untagged = Uint8Array.from(input);
const directory = input.readUInt32LE(4);
for (let i = 0; i < input.readUInt16LE(directory); i++) {
  const at = directory + 2 + i * 12;
  if (input.readUInt16LE(at) === 34675) {
    new DataView(type7.buffer).setUint16(at + 2, 7, true);
    // An unknown private tag leaves every other directory entry and pixel intact.
    new DataView(untagged.buffer).setUint16(at, 65000, true);
  }
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`identifies and preserves embedded TIFF ICC on PNG and TIFF conversion (${mode})`, async () => {
    const files = new Map([["/input.tif", input as Uint8Array], ["/type7.tif", type7], ["/untagged.tif", untagged], ["/profile.icc", profile]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({
        command: "magick", args, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    };
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%m %wx%h %[profiles]|%[icc:description]", "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: "TIFF 128x128 icc|sRGB IEC61966-2.1", stderr: "" });
    }
    for (const extension of ["png", "tif"]) for (const variant of ["rewrite", "type7", "resize", "attach", "untagged", "strip", "remove"]) {
      const source = variant === "type7" ? "/type7.tif" : variant === "attach" || variant === "untagged" ? "/untagged.tif" : "/input.tif";
      const options = variant === "resize" ? ["-resize", "64x64"] : variant === "attach" ? ["-profile", "/profile.icc"] : variant === "strip" ? ["-strip"] : variant === "remove" ? ["+profile", "icc"] : [];
      expect(await run([source, ...options, `/output.${extension}`])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = (mode === "retained" || mode === "command") ? await readFuseFile(filesystem, `/output.${extension}`) : files.get(`/output.${extension}`)!;
      const metadata = readImageMetadata(output);
      expect(metadata.icc).toEqual(["untagged", "strip", "remove"].includes(variant) ? undefined : profile);
      if (variant !== "strip") expect(metadata.density).toBe(96);
      const decoded = decodeImage(output);
      if (variant === "resize") {
        expect([decoded.width, decoded.height]).toEqual([64, 64]);
        expect(await run(["/untagged.tif", "-resize", "64x64", "/reference.png"])).toMatchObject({ exitCode: 0 });
        const reference = (mode === "retained" || mode === "command") ? await readFuseFile(filesystem, "/reference.png") : files.get("/reference.png")!;
        expect(decoded.data).toEqual(decodeImage(reference).data);
      } else expect(decoded.data).toEqual(pixels);
    }
  });
}

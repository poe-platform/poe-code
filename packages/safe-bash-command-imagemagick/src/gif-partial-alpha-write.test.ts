import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native PNG32 reencoding of libpng/contrib/testpngs/palette-8-tRNS.png,
// ArtifexSoftware/ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e.
// ImageMagick 7.1.2-36 Q16-HDRI produces identical GIFs with default dithering,
// FloydSteinberg, +dither, and -channel A -threshold 50% +channel:
// 164 colors, 93 transparent pixels.
const input = readFileSync(new URL("./fixtures/gif-partial-alpha/input.png", import.meta.url));
const native = decodeImage(readFileSync(new URL("./fixtures/gif-partial-alpha/native.gif", import.meta.url)));

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  it.each([
    { name: "default", options: [] },
    { name: "FloydSteinberg", options: ["-dither", "FloydSteinberg"] },
    { name: "no dither", options: ["+dither"] },
    { name: "threshold", options: ["-channel", "A", "-threshold", "50%", "+channel"] }
  ])(`preserves GIF alpha classification and visible colors (${mode}, $name)`, async ({ name, options }) => {
    const original = Uint8Array.from(input);
    const files = new Map([["/in.png", Uint8Array.from(input)]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", input);
    const args = ["/in.png", ...options, "-write", "/copy.gif", "-write", "PNG32:/after.png", "/out.gif"];
    const result = mode === "command"
      ? await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write() {} }
        })
      : mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    const retained = mode === "retained" || mode === "command";
    const bytes = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
    expect(retained ? await readFuseFile(filesystem, "/copy.gif") : files.get("/copy.gif")).toEqual(bytes);
    const output = decodeImage(bytes);
    expect([output.width, output.height]).toEqual([256, 1]);
    expect(output.data.filter((value, i) => i % 4 === 3 && value === 0)).toHaveLength(93);
    // Hidden RGB is immaterial for the no-dither writer, which retains source RGB.
    const expected = native.data.slice(), actual = output.data.slice();
    if (name === "no dither") for (let i = 0; i < expected.length; i += 4) {
      if (expected[i + 3] === 0) expected.fill(0, i, i + 3);
      if (actual[i + 3] === 0) actual.fill(0, i, i + 3);
    }
    expect(actual).toEqual(expected);
    const after = decodeImage(retained ? await readFuseFile(filesystem, "/after.png") : files.get("/after.png")!);
    const working = decodeImage(input).data.slice();
    if (name === "threshold") for (let i = 3; i < working.length; i += 4) working[i] = working[i]! < 128 ? 0 : 255;
    expect(after.data).toEqual(working);
    expect(retained ? await readFuseFile(filesystem, "/in.png") : files.get("/in.png")).toEqual(original);
    expect(Uint8Array.from(input)).toEqual(original);
  });
}

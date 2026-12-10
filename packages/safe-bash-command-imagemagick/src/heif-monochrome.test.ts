import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast/portable";
import { createCommandArguments } from "safe-bash-contracts/command";
import { identifyDisplayMetadata } from "./identify-file.js";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Native-decodable libavif monochrome and YUV420 controls, plus a grayscale PNG.
// Large source: libvips eef6e64 test/test-suite/images/17000x17000.avif.
const fixtures = [
  ["monochrome.avif", "AVIF 16x16 8 sRGB TopLeft srgb  3.0"],
  ["monochrome-rgb.avif", "AVIF 16x16 8 sRGB TopLeft srgb  3.0"],
  ["monochrome-large.avif", "AVIF 17000x17000 8 sRGB TopLeft srgb  3.0"],
  ["monochrome.png", "PNG 16x16 8 Gray Undefined gray  2.0"]
] as const;
for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) {
    it(`reports loaded monochrome AVIF channels (${command}, ${mode})`, async () => {
      const files = new Map(fixtures.map(([name]) => [`/${name}`, readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]));
      const originals = new Map([...files].map(([name, bytes]) => [name, Buffer.from(bytes)]));
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
        "%m %wx%h %z %[colorspace] %[orientation] %[channels]\\n", ...files.keys()];
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = mode === "command" ? { ...await (command === "magick" ? createMagickCommand() : createIdentifyCommand()).execute({
        command, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }), stdout, stderr } : mode === "sync" ? (command === "magick" ? runMagickCliSync : runIdentifyCliSync)(args, files)
        : await (command === "magick" ? runMagickCli : runIdentifyCli)(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0, stdout: fixtures.map(([, expected]) => expected + "\n").join(""), stderr: "" });
      for (const [name, bytes] of files) {
        expect(bytes).toEqual(originals.get(name));
        expect(Buffer.from(await readFuseFile(filesystem, name))).toEqual(bytes);
      }
    });
  }
}

it("normalizes HEIF loaded channels without changing encoded metadata or alpha", () => {
  const metadata = readImageMetadata(readFileSync(new URL("./fixtures/monochrome-large.avif", import.meta.url)));
  expect(metadata).toMatchObject({ space: "b-w", channels: 1, properties: { "heic:cicp": "1/13/6/1" } });
  for (const format of ["avif", "heif", "heic"] as const) for (const hasAlpha of [false, true]) {
    expect(identifyDisplayMetadata({ ...metadata, format, hasAlpha })).toMatchObject({
      space: "srgb", channels: hasAlpha ? 4 : 3, hasAlpha, properties: metadata.properties
    });
  }
  expect(metadata).toMatchObject({ space: "b-w", channels: 1 });
});

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`rejects monochrome AVIF pixel reads without replacing output (${mode})`, async () => {
    const bytes = readFileSync(new URL("./fixtures/monochrome.avif", import.meta.url));
    const previous = Uint8Array.of(42);
    const files = new Map<string, Uint8Array>([["/input.avif", bytes], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, value] of files) await writeFuseFile(filesystem, name, value);
    for (const args of [["identify", "-ping", "-format", "%[mean]", "/input.avif"], ["/input.avif", "/out.png"]]) {
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
      expect(files.get("/out.png")).toEqual(previous);
      expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
    }
  });
}

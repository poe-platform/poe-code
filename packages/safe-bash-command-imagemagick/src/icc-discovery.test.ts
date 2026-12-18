import { readFileSync } from "node:fs";
import { decodePngImage, getImageProperty } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createMagickCommand, runConvertCli, runIdentifyCli, runMagickCli, runMagickCliSync } from "./index.js";

it.each([
  ["magick", runMagickCli], ["convert", runConvertCli], ["identify", runIdentifyCli]
] as const)("%s reports bundled LittleCMS without claiming external delegate discovery", async (_name, run) => {
  const configure = await run(["-list", "configure"], new Map());
  expect(configure).toMatchObject({ exitCode: 0, stderr: "" });
  expect(configure.stdout.split("\n").find(line => line.startsWith("DELEGATES"))?.split(" ").filter(Boolean))
    .toEqual(["DELEGATES", "png", "jpeg", "webp", "tiff", "gif", "svg", "freetype", "lcms"]);
  expect(await run(["-version"], new Map())).toEqual({
    exitCode: 0, stdout: "Version: ImageMagick 7.1.1-safe-bash (@poe-code/image-ast)\n", stderr: ""
  });
  expect(await run(["-list", "delegate"], new Map())).toEqual({
    exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'delegate'\n"
  });
});

// Recorded Pillow/ImageCms relative-colorimetric transform, black-point compensation off.
// The 64x32 Display P3 source includes straight alpha 0/64/128/255 and Unicode text.
const sourceBytes = new Uint8Array(readFileSync(new URL("./fixtures/icc/color-p3-alpha.png", import.meta.url)));
const reference = decodePngImage(new Uint8Array(readFileSync(new URL("./fixtures/icc/color-conversion-reference.png", import.meta.url))));

it.each(["sync", "command"])("converts Display P3 to sRGB including hidden RGB through %s", async route => {
  const source = decodePngImage(sourceBytes);
  const files = new Map([["/source.png", sourceBytes], ["/sRGB.icc", reference.icc!]]);
  const args = ["/source.png", "-intent", "relative", "+black-point-compensation", "-profile", "/sRGB.icc", "-depth", "8", "/converted.png"];
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  let stderr = "";
  const result = route === "sync" ? runMagickCliSync(args, files) : await createMagickCommand().execute({
    command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result, stderr).toMatchObject({ exitCode: 0 });
  expect(stderr).toBe("");
  const bytes = route === "sync" ? files.get("/converted.png")! : await readFuseFile(fs, "/converted.png");
  const output = decodePngImage(bytes);
  expect([output.width, output.height]).toEqual([source.width, source.height]);
  expect(Array.from(bytes.subarray(24, 26))).toEqual([8, 6]); // PNG RGBA8
  expect(getImageProperty(output.properties, "Description")).toBe("KEEP exact caption: café e\u0301");
  expect(output.icc).toEqual(reference.icc);
  expect(output.icc).not.toEqual(source.icc);
  let maximum = 0, hiddenMaximum = 0, total = 0, hiddenChanges = 0;
  for (let pixel = 0; pixel < source.width * source.height; pixel++) {
    const offset = pixel * 4;
    expect(output.data[offset + 3]).toBe(source.data[offset + 3]);
    for (let channel = 0; channel < 3; channel++) {
      const error = Math.abs(output.data[offset + channel]! - reference.data[offset + channel]!);
      maximum = Math.max(maximum, error);
      total += error;
      if (source.data[offset + 3] === 0) {
        hiddenMaximum = Math.max(hiddenMaximum, error);
        if (output.data[offset + channel] !== source.data[offset + channel]) hiddenChanges++;
      }
    }
  }
  expect(maximum).toBeLessThanOrEqual(2);
  expect(total / (source.width * source.height * 3)).toBeLessThanOrEqual(0.25);
  expect(hiddenMaximum).toBeLessThanOrEqual(2);
  expect(hiddenChanges).toBeGreaterThan(0);
});

import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Independently encoded PNG: LittleCMS sRGB profile, EXIF Make/Model, 4x3 RGBA pixels.
const tagged = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAABeGlDQ1BJQ0MgUHJvZmlsZQAAeJx1kb9Lw0AUx79tlUpb6aCgSIcMVRxaEAVx1Dp0KVJqBasuyTVphSQNlxQproKLQ8FBdPHX4H+gq+CqIAiKIOLs6K9FSnzXFFqkvfDyPnzvvo937wB/RmeG3TcPGKbDc+mUtFpYk4LvCCOEEYqYzGxrIZvNoOf6eYRP5IekqNX7XNcVLqo2A3wDxLPM4g4xdYPMlmMJ3iMeZmW5SHxCnODUIPGt0BWP3wSXPP4SzPO5RcAvakqlDlY6mJW5QTxJHDf0Kmv1I24SUc2VZcpjFDHYyCGNFCQoqGITOhwkKZs0s+6+qaZvCRXyMPpbqIGTo4QyeROkVqmqSlkjXaVPR03M/f88bW1m2qseSQH9r677OQ4E94FG3XV/T123cQYEXoBrs+2v0Jzmvkmvt7X4MRDdAS5v2ppyAFztAqPPlszlphSg8Gsa8HEBDBaAoXsgtO7NqrWP8ycgv01PdAccHgETdD668Qfr8WgA7MZviQAAADxlWElmSUkqAAgAAAACAA8BAgANAAAAJgAAABABAgAJAAAAMwAAAAAAAABQYXJpdHlDYW1lcmEATW9kZWxPbmUA/Lo7IQAAADNJREFUeJwNyKERAEAIA8F0gKEXNJVgTn9DFMtHZC6zykAd8IJbT1lcl8HdQsoxjGHQ+n+xWBKFFoQJIwAAAABJRU5ErkJggg==", "base64");
const plain = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAM0lEQVR4nA3IoREAQAgDwXSAoRc0lWBOf0MUy0dkLrPKQB3wgltPWVyXwd1CyjGMYdD6f7FYEoUWhAkjAAAAAElFTkSuQmCC", "base64");

// Original Apple profile from GhostPDL cm-fig5.png, carried by one RGB pixel.
const apple = readFileSync(new URL("./fixtures/apple-color-lcd.png", import.meta.url));
const renamed = readFileSync(new URL("./fixtures/apple-color-lcd-renamed.png", import.meta.url));
const legacy = readFileSync(new URL("./fixtures/apple-color-lcd-legacy.png", import.meta.url));

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
  for (const identify of [false, true, "ping"]) {
    it.each([
      { input: apple, options: [], expected: "Color LCD" },
      { input: renamed, options: [], expected: "Color LCD" },
      { input: legacy, options: [], expected: "Display" },
      { input: apple, options: ["-set", "icc:description", "override"], expected: "override" },
      { input: tagged, options: [], expected: "sRGB built-in" },
      { input: plain, options: [], expected: "" },
      { input: tagged, options: ["+profile", "icc"], expected: "" },
      { input: tagged, options: ["-strip"], expected: "" },
      { input: tagged, options: ["-set", "icc:description", "override"], expected: "override" }
    ].filter(test => !identify || (test.input !== plain && test.options.length === 0)))(
      `reads embedded ICC description (${mode}, identify=${identify}): $options, $expected`,
      async ({ input, options, expected }) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", input);
        const format = "%[icc:description]|%[ICC:Description]";
        const args = identify ? ["identify", ...(identify === "ping" ? ["-ping"] : []), "-quiet", "-format", format, "/input.png"]
          : ["-quiet", "/input.png", ...options, "-format", format, "info:"];
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(args, new Map([["/input.png", input]]))
          : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : new Map([["/input.png", input]]));
        expect({ ...result, stdout: "stdout" in result ? result.stdout : stdout, stderr: "stderr" in result ? result.stderr : stderr })
          .toEqual({ exitCode: 0, stdout: `${expected}|${expected}`, stderr: "" });
      }
    );
  }
}

it("preserves the ICC bytes, EXIF Make/Model and raster on a plain public-command PNG32 rewrite", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", tagged);
  const argumentValues = createCommandArguments(["input.png", "PNG32:-"]);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
  const output = Buffer.concat(chunks);
  const original = decodeImage(tagged), rewritten = decodeImage(output);
  expect(original.icc).toHaveLength(588);
  expect(original.exif).toHaveLength(60);
  expect(rewritten).toMatchObject({ width: 4, height: 3, icc: original.icc, exif: original.exif });
  expect(rewritten.data).toEqual(original.data);
  expect(runMagickCliSync(["/output.png", "-format", "%[exif:Make]|%[exif:Model]", "info:"], new Map([["/output.png", output]])))
    .toEqual({ exitCode: 0, stdout: "ParityCamera|ModelOne", stderr: "" });
});

it.each([apple, renamed, legacy])("preserves Apple profile bytes, pixels and copyright on rewrite", input => {
  const files = new Map([["/input.png", input]]);
  expect(runMagickCliSync(["/input.png", "/output.png"], files).exitCode).toBe(0);
  const output = files.get("/output.png")!;
  expect(decodeImage(output).icc).toEqual(decodeImage(input).icc);
  expect(decodeImage(output).data).toEqual(decodeImage(input).data);
  expect(runMagickCliSync(["identify", "-format", "%[icc:copyright]", "/output.png"], files))
    .toEqual({ exitCode: 0, stdout: "Copyright Apple Inc., 2022", stderr: "" });
});

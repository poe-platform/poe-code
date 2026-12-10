import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

const nativeSharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");
const input = readFileSync(new URL("../../image-ast/src/fixtures/palette-8-tRNS.png", import.meta.url));
const source = decodeImage(input);

it.each(["buffered", "retained", "command", "sdk-sync", "sdk-async"])("preserves indexed PNG partial alpha in GIF (%s)", async mode => {
  let output: Uint8Array;
  if (mode === "sdk-sync") output = sharp(input).gif().toBufferSync();
  else if (mode === "sdk-async") output = await sharp(input).gif().toBuffer();
  else {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", input);
    const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(["/input.png", "gif:-"]).args, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { errors.push(chunk.slice()); } }
    }) : await runConvertCli(["/input.png", "gif:-"], mode === "buffered" ? new Map([["/input.png", input]]) : { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe("");
    expect(await readFuseFile(fs, "/input.png")).toEqual(new Uint8Array(input));
    output = "stdoutBytes" in result ? result.stdoutBytes! : Buffer.concat(chunks);
  }
  const pixels = await nativeSharp(output).ensureAlpha().raw().toBuffer();
  expect([...pixels].filter((_, i) => i % 4 === 3 && pixels[i] === 0)).toHaveLength(1);
  for (let x = 0; x < 256; x++) {
    expect(pixels[x * 4 + 3]).toBe(x === 253 ? 0 : 255);
    if (x !== 253) expect(pixels.subarray(x * 4, x * 4 + 3)).toEqual(Buffer.from(source.data.subarray(x * 4, x * 4 + 3)));
  }
  expect(input).toEqual(readFileSync(new URL("../../image-ast/src/fixtures/palette-8-tRNS.png", import.meta.url)));
});

it.each([false, true])("keeps explicit alpha thresholding before GIF conversion (retained=%s)", async retained => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", input);
  const result = await runConvertCli(["/input.png", "-channel", "A", "-threshold", "50%", "+channel", "gif:-"], retained ? { filesystem: fs, cwd: "/" } : new Map([["/input.png", input]]));
  expect(result.exitCode).toBe(0);
  const pixels = await nativeSharp(result.stdoutBytes!).ensureAlpha().raw().toBuffer();
  expect([...pixels].filter((_, i) => i % 4 === 3 && pixels[i] === 0)).toHaveLength(93);
  for (let x = 0; x < 256; x++) {
    const alpha = source.data[x * 4 + 3]! < 128 ? 0 : 255;
    expect(pixels[x * 4 + 3]).toBe(alpha);
    if (alpha) expect(pixels.subarray(x * 4, x * 4 + 3)).toEqual(Buffer.from(source.data.subarray(x * 4, x * 4 + 3)));
  }
});

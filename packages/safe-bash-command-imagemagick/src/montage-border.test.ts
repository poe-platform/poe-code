import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createMontageCommand, runMontageCli, runMontageCliSync } from "./index.js";

it.each(["white", "none"])("preserves montage canvas alpha with translucent borders over %s", async background => {
  // More than 256 colors prevents PNG palette optimization from hiding the alpha flag.
  const pixels = new Uint8Array(20 * 20 * 4);
  let state = 1234567;
  for (let i = 0; i < pixels.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[i] = state & 255;
  }
  const input = await sharp(pixels, {raw: {width: 20, height: 20, channels: 4}}).bmp().toBuffer();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.bmp", input);
  const files = new Map([["/in.bmp", input]]);
  const args = ["-tile", "2x1", "-geometry", "19x19+2+3", "-background", background,
    "-border", "2", "-bordercolor", "#12345680", "/in.bmp", "/in.bmp", "png:/out.png"];
  expect(runMontageCliSync(args, files)).toMatchObject({exitCode: 0, stderr: ""});
  expect(await runMontageCli(args, {filesystem: fs, cwd: "/"})).toMatchObject({exitCode: 0, stderr: ""});
  const expected = decodeImage(files.get("/out.png")!);
  expect(expected.hasAlpha).toBe(background === "none");
  expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(expected);
});

for (const mode of ["command", "buffered", "sync"] as const)
for (const count of [1, 2, 3])
it.each([0, 1, 2, 3])(`includes both border sides in fixed montage cells via ${mode}, ${count} tiles, border %i`, async border => {
  const input = readFileSync(new URL("./fixtures/sticker.png", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", input);
  const files = new Map([["/in.png", input]]);
  const args = ["-geometry", "40x30+2+5", "-tile", `${count}x1`, "-border", String(border),
    "-bordercolor", "red", ...Array<string>(count).fill("/in.png"), "/out.png"];
  if (mode === "command") {
    const argumentValues = createCommandArguments(args);
    const stderr: unknown[] = [];
    const context: CommandContext = {
      command: "montage", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr.push(chunk); } }, registerCleanup() {}
    };
    expect((await createMontageCommand().execute(context)).exitCode).toBe(0);
    expect(stderr).toEqual([]);
  } else {
    const result = mode === "sync" ? runMontageCliSync(args, files) : await runMontageCli(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }
  const output = decodeImage(mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
  // Native ImageMagick 7: each 40x30 cell includes two borders and 2x5 padding.
  expect([output.width, output.height]).toEqual([count * (44 + border * 2), 40 + border * 2]);
});

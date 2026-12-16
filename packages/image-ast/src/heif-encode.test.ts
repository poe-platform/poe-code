import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";
import { decodeHeifImage } from "./codecs/heif.js";

it.each(["heic", "heif", "avif"] as const)("encodes %s through sync, async and retained APIs", async format => {
  const input = await sharp({ create: { width: 3, height: 2, channels: 4, background: "red" } }).png().toBuffer();
  const outputs = [sharp(input).toFormat(format).toBufferSync(), await sharp(input)[format]().toBuffer()];
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  await writeFuseFile(filesystem, "/out", Uint8Array.of(42));
  await sharp("/in.png", { filesystem }).toFormat(format).toFile("/out");
  outputs.push(await readFuseFile(filesystem, "/out"));
  for (const bytes of outputs) {
    const image = decodeHeifImage(bytes);
    expect(image).toMatchObject({ width: 3, height: 2 });
    expect(image.data[0]).toBeGreaterThan(245);
    expect(image.data[3]).toBe(255);
  }
  expect(sharp.format[format].output).toEqual({ file: true, buffer: true, stream: true });
});

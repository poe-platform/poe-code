import { expect, it } from "vitest";
import sharp from "./index.js";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";

it.each(["heic", "heif", "avif"] as const)("rejects %s output without creating or replacing files", async format => {
  const input = await sharp({ create: { width: 3, height: 2, channels: 4, background: "red" } }).png().toBuffer();
  expect(() => sharp(input).toFormat(format).toBufferSync()).toThrow("no HEVC/AV1 encode delegate");
  await expect(sharp(input)[format]().toBuffer()).rejects.toThrow("no HEVC/AV1 encode delegate");
  const filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/in.png", input);
  for (const existing of [false, true]) {
    if (existing) await filesystem.writeFile("/out", Uint8Array.of(42));
    await expect(sharp("/in.png", { filesystem: filesystem.fuse! }).toFormat(format).toFile("/out")).rejects.toThrow("no HEVC/AV1 encode delegate");
    if (existing) expect(await filesystem.readFile("/out")).toEqual(Uint8Array.of(42));
    else await expect(filesystem.stat("/out")).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(sharp.format[format].output).toEqual({ file: false, buffer: false, stream: false });
});

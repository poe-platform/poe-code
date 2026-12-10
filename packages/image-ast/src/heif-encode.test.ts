import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";


it.each(["heic", "heif", "avif"] as const)("rejects %s output without creating or replacing files", async format => {
  const input = await sharp({ create: { width: 3, height: 2, channels: 4, background: "red" } }).png().toBuffer();
  expect(() => sharp(input).toFormat(format).toBufferSync()).toThrow("no HEVC/AV1 encode delegate");
  await expect(sharp(input)[format]().toBuffer()).rejects.toThrow("no HEVC/AV1 encode delegate");
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  for (const existing of [false, true]) {
    if (existing) await writeFuseFile(filesystem, "/out", Uint8Array.of(42));
    await expect(sharp("/in.png", { filesystem: filesystem }).toFormat(format).toFile("/out")).rejects.toThrow("no HEVC/AV1 encode delegate");
    if (existing) expect(await readFuseFile(filesystem, "/out")).toEqual(Uint8Array.of(42));
    else await expect(statFusePath(filesystem, "/out")).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(sharp.format[format].output).toEqual({ file: false, buffer: false, stream: false });
});

import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createCommandArguments } from "safe-bash-contracts";
import sharp, { readImageMetadata } from "@poe-code/image-ast";
import { createSipsCommand } from "./index.js";
import { writeProperties } from "./properties.js";

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAKklEQVR4nGO8LifJgA3o7xPBKs6EVRQPGA4aWNxFlmKV+MgQTR0bhoMGAD9wBHVBsGBTAAAAAElFTkSuQmCC", "base64"));

async function query(fs: FuseFileSystem, args: string[], maxInputBytes: number) {
  let stdout = "";
  const result = await createSipsCommand({ limits: { maxInputBytes } }).execute({
    command: "sips", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} },
  });
  return { ...result, stdout };
}

for (const property of ["pixelWidth", "all"]) {
  for (const count of [1, 2]) {
    test(`sips admits exactly ${count * 99} bytes for ${property} across ${count} operands`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.png", png);
      const read = vi.spyOn(fs, "read");
      const args = ["-g", property, ...Array<string>(count).fill("in.png")];
      await expect(query(fs, args, png.length * count - 1)).rejects.toMatchObject({ code: "EFBIG" });
      read.mockClear();
      expect(await query(fs, args, png.length * count)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("pixelWidth: 16") });
      expect(read).toHaveBeenCalledTimes(count);
      expect(read.mock.calls.map(call => [call[2], call[3]])).toEqual(Array.from({ length: count }, () => [0n, 99]));
    });
  }
}

test("sips reuses a prefix assembled from short filesystem reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", png);
  const read = fs.read.bind(fs);
  let physicalBytes = 0;
  vi.spyOn(fs, "read").mockImplementation(async (ino, fh, position, length, options) => {
    const bytes = await read(ino, fh, position, Math.min(length, 7), options);
    physicalBytes += bytes.length;
    return bytes;
  });
  expect(await query(fs, ["-g", "all", "in.png"], png.length)).toMatchObject({ exitCode: 0 });
  expect(physicalBytes).toBe(png.length);
});

test("sips only fetches uncovered bytes for metadata spanning the prefix", async () => {
  const description = "x".repeat(2000);
  const bytes = writeProperties(png, "png", new Map([["description", description]]), readImageMetadata(png));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", bytes);
  const read = vi.spyOn(fs, "read");
  expect(await query(fs, ["-g", "description", "in.png"], Infinity)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining(description) });
  expect(read.mock.calls[0]![2]).toBe(0n);
  for (const call of read.mock.calls.slice(1)) expect(call[2]).toBeGreaterThanOrEqual(1029n);
});

test("sips keeps large images bounded and admits their full logical size", async () => {
  const bytes = await sharp({ create: { width: 512, height: 512, channels: 3, background: "blue" } }).bmp().toBuffer();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.bmp", bytes);
  const read = vi.spyOn(fs, "read");
  await expect(query(fs, ["-g", "pixelWidth", "in.bmp"], bytes.length - 1)).rejects.toMatchObject({ code: "EFBIG" });
  expect(read).not.toHaveBeenCalled();
  expect(await query(fs, ["-g", "pixelWidth", "in.bmp"], bytes.length)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("pixelWidth: 512") });
  expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(1029);
});

test("sips queries GIF properties within the encoded file's byte budget", async () => {
  const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: "blue" } }).gif().toBuffer();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.gif", bytes);
  const read = vi.spyOn(fs, "read");
  expect(await query(fs, ["-g", "all", "in.gif"], bytes.length)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("pixelWidth: 16") });
  expect(read).toHaveBeenCalledTimes(1);
});

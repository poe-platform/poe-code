import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import sharp from "./index.js";

it("reports the encoded grayscale channel count for buffered and retained PNG output", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const data = Uint8Array.of(85, 255, 170, 0);
  const raw = { width: 2, height: 1, channels: 2 as const };
  const buffered = sharp(data, { raw }).png().toBufferWithObjectSync();
  const retained = await sharp(data, { raw, filesystem }).png().toFile("/out.png");
  const output = await readFuseFile(filesystem, "/out.png");
  expect(buffered.info.channels).toBe(1);
  expect({ ...retained, size: 0 }).toEqual({ ...buffered.info, size: 0 });
  expect([...output.subarray(24, 26)]).toEqual([2, 0]);
  expect(retained.size).toBe(output.length);
});

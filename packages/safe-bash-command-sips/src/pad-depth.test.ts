import { expect, it } from "vitest";
import { decodeImage, encodeImage, type RgbaImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createSipsCommand, runSipsCli } from "./index.js";

for (const retained of [false, true]) {
  for (const format of ["png", "tiff"] as const) {
    it.each([
      { channels: 1, depth: "ushort", width: 20, height: 16 },
      { channels: 1, depth: "ushort", width: 16, height: 14 },
      { channels: 1, depth: "ushort", width: 18, height: 12 },
      { channels: 1, depth: "ushort", width: 16, height: 12 },
      { channels: 2, depth: "ushort", width: 20, height: 16 },
      { channels: 3, depth: "ushort", width: 20, height: 16 },
      { channels: 4, depth: "ushort", width: 20, height: 16 },
      { channels: 1, depth: "uchar", width: 20, height: 16 },
    ] as const)(`pads ${format} samples exactly (retained=${retained}): %j`, async ({ channels, depth, width, height }) => {
      const hasAlpha = channels % 2 === 0;
      const samples = Uint16Array.from({ length: 16 * 12 * 4 }, (_, index) => {
        const pixel = Math.floor(index / 4), channel = index % 4;
        if (channel === 3 && !hasAlpha) return 65535;
        return channels === 1 ? pixel * 337 : 1 + ((pixel * channels + (channels === 2 && channel < 3 ? 0 : channel === 3 ? channels - 1 : channel)) * 12347 + 3123) % 65534;
      });
      const source: RgbaImage = { width: 16, height: 12, format, channels, depth,
        hasAlpha, density: 72, space: channels < 3 ? "b-w" : "srgb", data: Uint8Array.from(samples, value => Math.round(value / 257)),
        ...(depth === "ushort" ? { data16: samples } : {}) };
      const input = encodeImage(source, { format }).data;
      const original = input.slice();
      const args = ["-s", "format", "png", "-p", String(height), String(width), "--padColor", "737373", "in", "--out", "out"];
      let output: Uint8Array;
      if (retained) {
        const filesystem = createMemoryFuseFileSystem();
        await writeFuseFile(filesystem, "/in", input);
        expect(await runSipsCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
        output = await readFuseFile(filesystem, "/out");
        expect(await readFuseFile(filesystem, "/in")).toEqual(original);
      } else {
        const files = new Map([["in", input]]);
        expect(await runSipsCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        output = files.get("out")!;
        expect(input).toEqual(original);
      }
      const actual = decodeImage(output);
      expect(actual).toMatchObject({ width, height, depth, channels, hasAlpha });
      const left = (width - 16) / 2, top = (height - 12) / 2;
      const expected = Array.from({ length: width * height * 4 }, (_, index) => {
        const pixel = Math.floor(index / 4), x = pixel % width - left, y = Math.floor(pixel / width) - top, channel = index % 4;
        if (x < 0 || x >= 16 || y < 0 || y >= 12) return channel === 3 ? 65535 : 115 * 257;
        return samples[(y * 16 + x) * 4 + channel]!;
      });
      expect(Array.from(depth === "ushort" ? actual.data16! : actual.data)).toEqual(depth === "ushort" ? expected : expected.map(value => Math.round(value / 257)));
    });
  }
}

it("preserves RGBA16 TIFF samples and transparent borders through command execution", async () => {
  const data16 = Uint16Array.from({ length: 6 * 4 * 4 }, (_, index) => 1 + (12347 * index + 3123) % 65534);
  const input = encodeImage({ width: 6, height: 4, format: "tiff", space: "srgb", channels: 4, depth: "ushort", density: 72,
    hasAlpha: true, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.tiff", input);
  expect(await createSipsCommand().execute({ command: "sips",
    args: createCommandArguments(["-p", "6", "8", "in.tiff", "--out", "out.tiff"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  })).toMatchObject({ exitCode: 0 });
  const output = decodeImage(await readFuseFile(fs, "/out.tiff"));
  expect(output).toMatchObject({ width: 8, height: 6, depth: "ushort", channels: 4, hasAlpha: true });
  const expected = new Uint16Array(8 * 6 * 4);
  for (let y = 0; y < 4; y++) expected.set(data16.subarray(y * 24, (y + 1) * 24), ((y + 1) * 8 + 1) * 4);
  expect(output.data16).toEqual(expected);
});

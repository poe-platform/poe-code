import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

for (const [channel, index] of [["K", 3], ["G", 1]] as const) {
  test(`bundled convert rounds edited CMYK ${channel} half quanta consistently`, async () => {
    // Q16-HDRI ScaleQuantumToShort adds 0.5 before integer conversion.
    const values = [1, 3, 255, 257, 32767, 32769, 40001, 40003, 65533, 65535];
    const input = Buffer.alloc(values.length * 10);
    const expected = Buffer.alloc(input.length), gray = Buffer.alloc(values.length * 2);
    values.forEach((value, pixel) => {
      input.writeUInt16BE(value, (pixel * 5 + index) * 2);
      input.writeUInt16BE(65535, (pixel * 5 + 4) * 2);
      expected.writeUInt16BE(Math.round(value * 0.5), (pixel * 5 + index) * 2);
      expected.writeUInt16BE(65535, (pixel * 5 + 4) * 2);
      gray.writeUInt16BE(Math.round(value * 0.5), pixel * 2);
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const stderr: Uint8Array[] = [];
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["-size", `${values.length}x1`, "-depth", "16", "-endian", "MSB", "cmyka:/in.raw",
          "-channel", channel, "-evaluate", "Multiply", "0.5",
          "-write", "cmyka:/direct.raw", "-write", "cmyk:/inks.raw", "-separate", "+channel", "gray:/gray.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/direct.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/inks.raw")), expected.filter((_, i) => i % 10 < 8));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/gray.raw")), gray);
    } finally {
      await fs.destroy();
    }
  });
}

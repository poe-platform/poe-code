import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const limited of [false, true]) {
  test(`published SoX spectrogram preserves silent PCM and bounds side output: ${limited}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      ...(limited ? { limits: { maxOutputBytes: 32044 } } : {})
    }));
    try {
      const pcm = { sampleRate: 8000, channels: [new Float64Array(8000)] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      await writeFuseFile(fs, "/spectrum.png", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8000s spectrogram -x 100 -y 64 -r -o spectrum.png");
      assert.equal(result.exitCode, limited ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const audio = await readFuseFile(fs, "/out.wav");
      const png = Buffer.from(await readFuseFile(fs, "/spectrum.png"));
      if (limited) {
        assert.ok(result.stderr.includes("Output byte limit"), result.stderr);
        assert.deepEqual(audio, previous);
        assert.deepEqual(new Uint8Array(png), previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(audio), pcm);
        const width = png.readUInt32BE(16);
        assert.ok(width > 0 && width <= 100);
        assert.equal(png.readUInt32BE(20), 64);
        assert.equal(png[25], 3);
        const data: Buffer[] = [];
        for (let offset = 8; offset < png.length;) {
          const length = png.readUInt32BE(offset);
          if (png.toString("ascii", offset + 4, offset + 8) === "IDAT")
            data.push(png.subarray(offset + 8, offset + 8 + length));
          offset += length + 12;
        }
        assert.deepEqual(inflateSync(Buffer.concat(data)), Buffer.alloc((width + 1) * 64));
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) {
  test(`bundled ImageMagick writes DXT textures through suffix, prefix and stdout (alpha=${alpha})`, async () => {
    const width = 17, height = 11;
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => [255, 0, 0, alpha ? 68 : 255][i % 4]!);
    const png = encodeImage({ width, height, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: alpha }, { format: "png", pngColorType: alpha ? 6 : 2 }).data;
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/chart.png", png);
      for (const coder of ["dxt1", "dxt5"]) {
        const dxt5 = coder === "dxt5" && alpha;
        for (const [destination, path] of [[`sample.${coder}`, `sample.${coder}`], [`${coder}:pref${coder}`, `pref${coder}`], [`${coder.toUpperCase()}:-`, undefined]] as const) {
          const result = await shell.exec(`magick chart.png ${destination}`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          const bytes = path ? await readFuseFile(fs, `/${path}`) : result.stdoutBytes;
          const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          assert.equal(Buffer.from(bytes.subarray(0, 8)).toString("hex"), "444453207c000000");
          assert.equal(header.getUint32(12, true), height);
          assert.equal(header.getUint32(16, true), width);
          assert.equal(header.getUint32(80, true), 4, "DDS FOURCC pixel format");
          assert.equal(Buffer.from(bytes.subarray(84, 88)).toString(), dxt5 ? "DXT5" : "DXT1");
          const blockSize = dxt5 ? 16 : 8, surfaceSize = Math.ceil(width / 4) * Math.ceil(height / 4) * blockSize;
          assert.equal(header.getUint32(20, true), surfaceSize);
          assert.ok(bytes.length >= 128 + surfaceSize, "complete top-level surface");
          // Independently inspect BC3 alpha endpoints/indices for the top-left pixel.
          if (dxt5) {
            const a = bytes[128]!, b = bytes[129]!, index = bytes[130]! & 7;
            const value = index === 0 ? a : index === 1 ? b : a > b ? Math.floor(((8 - index) * a + (index - 1) * b) / 7) : index === 6 ? 0 : index === 7 ? 255 : Math.floor(((6 - index) * a + (index - 1) * b) / 5);
            assert.equal(value, 68);
          }
          await writeFuseFile(fs, "/reopen.dds", bytes);
          const reopened = await shell.exec("magick 'reopen.dds[0]' -depth 8 rgba:-");
          assert.equal(reopened.exitCode, 0, reopened.stderr);
          assert.equal(reopened.stdoutBytes.length, data.length);
          for (let i = 0; i < data.length; i++) assert.equal(reopened.stdoutBytes[i], i % 4 === 3 && !dxt5 ? 255 : data[i], `sample ${i}`);
        }
      }
      const plain = await shell.exec("magick chart.png -define dds:compression=none plain.dds");
      assert.equal(plain.exitCode, 0, plain.stderr);
      const bytes = await readFuseFile(fs, "/plain.dds");
      assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) & 0x40, 0x40, "plain DDS still supports uncompressed RGB");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "plain.dds", "prefdxt1", "prefdxt5", "reopen.dds", "sample.dxt1", "sample.dxt5"]);
      assert.deepEqual(await readFuseFile(fs, "/chart.png"), png);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const admission of ["memory", "cpu"] as const) {
  test(`DXT ${admission} refusal preserves output and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0;
    try {
      await writeFuseFile(fs, "/prefdxt5", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:#ff000044", "dxt5:prefdxt5"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { throw reason; } } : {}),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message), Buffer.concat(stderr).toString());
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefdxt5"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefdxt5"]);
    } finally { await fs.destroy(); }
  });
}

test("cancelling DXT conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel DXT input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefdxt1", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "dxt1:prefdxt1"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; },
      }; } },
      stdout: { async write() { assert.fail("output after cancellation"); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    })), error => error === reason);
    assert.equal(returned, true);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/prefdxt1"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefdxt1"]);
  } finally { await fs.destroy(); }
});

test("DXT stdout respects output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let live = 0, peak = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:#ff000044", "dxt5:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(peak > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally { await fs.destroy(); }
});

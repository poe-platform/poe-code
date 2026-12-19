import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes WPG records through suffix, prefix, stdout and -write", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 23, 94, 173, 64];
        const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!);
        const input = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
        await writeFuseFile(fs, "/chart.png", input);
        for (const [destination, path] of [["sample.wpg", "sample.wpg"], ["wpg:prefwpg", "prefwpg"], ["WPG:upper", "upper"], ["wpg:-", undefined], ["-write wpg:copy null:", "copy"]] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
            assert.deepEqual([...bytes.subarray(0, 12)], [255, 87, 80, 67, 16, 0, 0, 0, 1, 22, 1, 0]);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let bitmap = false;
            for (let offset = view.getUint32(4, true); offset < bytes.length;) {
                const type = bytes[offset++]!;
                let size = bytes[offset++]!;
                if (size === 255) {
                    size = view.getUint16(offset, true); offset += 2;
                    if (size >= 32768) { size = (size & 32767) * 65536 + view.getUint16(offset, true); offset += 2; }
                }
                assert.ok(offset + size <= bytes.length);
                if (type === 11) {
                    bitmap = true;
                    assert.equal(view.getUint16(offset, true), 17);
                    assert.equal(view.getUint16(offset + 2, true), 11);
                    assert.ok([1, 4, 8].includes(view.getUint16(offset + 4, true)));
                }
                offset += size;
            }
            assert.ok(bitmap);
            if (path) {
                const identified = await shell.exec(`identify -format '%m %wx%h' ${path}`);
                assert.equal(identified.exitCode, 0, identified.stderr);
                assert.equal(identified.stdout, "WPG 17x11");
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "copy", "prefwpg", "sample.wpg", "upper"]);
        const original = new TextEncoder().encode("preserved");
        await writeFuseFile(fs, "/existing.wpg", original);
        const refused = await shell.exec("magick -limit memory 0 -limit disk 0 chart.png wpg:existing.wpg");
        assert.notEqual(refused.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/existing.wpg"), original);
    } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu"] as const) {
  test(`WPG ${admission} refusal preserves the destination and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0;
    try {
      await writeFuseFile(fs, "/prefwpg", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:red", "wpg:prefwpg"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { throw reason; } } : {}),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message));
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefwpg"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefwpg"]);
    } finally { await fs.destroy(); }
  });
}

test("WPG stdout obeys output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let live = 0, peak = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "wpg:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(peak > 0);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});

test("cancelling WPG conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel WPG input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefwpg", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "wpg:prefwpg"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefwpg"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefwpg"]);
  } finally { await fs.destroy(); }
});

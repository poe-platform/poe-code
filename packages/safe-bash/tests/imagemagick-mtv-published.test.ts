import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes MTV RGB bytes through suffix, prefix, stdout and -write", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 23, 94, 173, 64];
        const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!);
        const input = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
        await writeFuseFile(fs, "/chart.png", input);
        for (const [destination, path] of [["sample.mtv", "sample.mtv"], ["mtv:prefmtv", "prefmtv"], ["MTV:upper", "upper"], ["mtv:-", undefined], ["-write mtv:copy null:", "copy"]] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
            assert.equal(new TextDecoder().decode(bytes.subarray(0, 6)), "17 11\n");
            assert.equal(bytes.length, 6 + 17 * 11 * 3);
            assert.deepEqual(bytes.subarray(6), pixels.filter((_, i) => i % 4 !== 3));
            if (path) {
                const identified = await shell.exec(`identify -format '%m %wx%h' mtv:${path}`);
                assert.equal(identified.exitCode, 0, identified.stderr);
                assert.equal(identified.stdout, "MTV 17x11");
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "copy", "prefmtv", "sample.mtv", "upper"]);
        const original = new TextEncoder().encode("preserved");
        await writeFuseFile(fs, "/existing.mtv", original);
        const refused = await shell.exec("magick -limit memory 0 -limit disk 0 chart.png mtv:existing.mtv");
        assert.notEqual(refused.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/existing.mtv"), original);
    } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu"] as const) {
  test(`MTV ${admission} refusal preserves the destination and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3);
    let live = 0, reading = false;
    try {
      await writeFuseFile(fs, "/prefmtv", original);
      await writeFuseFile(fs, "/input.ppm", Uint8Array.from([...new TextEncoder().encode("P6\n1 1\n255\n"), 18, 52, 86]));
      const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
        const bytes = await fs.read(...args);
        reading = true;
        return bytes;
      } };
      await assert.rejects(Promise.resolve(createMagickCommand().execute({
        command: "magick", args: ["input.ppm", "mtv:prefmtv"],
        fs: observed, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write() { assert.fail("budget failure must retain its reason"); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { if (reading) throw reason; } } : {}),
      })), error => error === reason);
      if (admission === "cpu") assert.ok(reading, "CPU refusal occurs after reading starts");
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefmtv"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.ppm", "prefmtv"]);
    } finally { await fs.destroy(); }
  });
}

test("MTV stdout obeys output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let live = 0, peak = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "mtv:-"],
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

test("cancelling MTV conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel MTV input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefmtv", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "mtv:prefmtv"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefmtv"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefmtv"]);
  } finally { await fs.destroy(); }
});

test("MTV file output admission preserves existing bytes without a literal prefix file", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  const original = new TextEncoder().encode("preserved");
  let live = 0;
  try {
    await writeFuseFile(fs, "/prefmtv", original);
    const result = await createMagickCommand({ limits: { maxFileBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "mtv:prefmtv"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(stderr).toString().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/prefmtv"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefmtv"]);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// IPLab: endian marker, version, data block, planar samples, then a fini block.
// Parse independently of ImageMagick so PNG fallback or interleaved RGB cannot pass.
function readIpl(bytes: Uint8Array): Uint8Array {
  const text = new TextDecoder(), marker = text.decode(bytes.subarray(0, 4));
  assert.ok(marker === "iiii" || marker === "mmmm", marker);
  const little = marker === "iiii", view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(4, little), 4);
  assert.equal(text.decode(bytes.subarray(8, 16)), "100fdata");
  assert.equal(view.getUint32(20, little), 17);
  assert.equal(view.getUint32(24, little), 11);
  assert.equal(view.getUint32(28, little), 3);
  assert.equal(view.getUint32(32, little), 1); // z
  assert.equal(view.getUint32(36, little), 1); // time
  assert.equal(view.getUint32(40, little), 0); // unsigned 8-bit samples
  const planeSize = 17 * 11;
  assert.equal(view.getUint32(16, little), 28 + planeSize * 3);
  assert.equal(bytes.length, 44 + planeSize * 3 + 8);
  assert.equal(text.decode(bytes.subarray(-8, -4)), "fini");
  assert.equal(view.getUint32(bytes.length - 4, little), 0);
  const rgb = new Uint8Array(planeSize * 3);
  for (let pixel = 0; pixel < planeSize; pixel++) for (let channel = 0; channel < 3; channel++) {
    rgb[pixel * 3 + channel] = bytes[44 + channel * planeSize + pixel]!;
  }
  return rgb;
}

test("bundled ImageMagick writes IPL through suffix, prefix, stdout and -write", async () => {
  const png = readFileSync(new URL("./fixtures/imagemagick-picon.png", import.meta.url));
  const expected = decodeImage(png).data.filter((_, index) => index % 4 !== 3);
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/chart.png", png);
    for (const [destination, path] of [["sample.ipl", "sample.ipl"], ["ipl:prefipl", "prefipl"], ["IPL:upper", "upper"], ["ipl:-", undefined], ["-write ipl:written null:", "written"]] as const) {
      const result = await shell.exec(`magick chart.png ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
      assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), "iiii");
      assert.deepEqual(readIpl(bytes), expected);
      if (path) {
        const reopened = await shell.exec(`magick ipl:${path} -depth 8 rgb:-`);
        assert.equal(reopened.exitCode, 0, reopened.stderr);
        assert.deepEqual(reopened.stdoutBytes, expected);
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefipl", "sample.ipl", "upper", "written"]);
    assert.deepEqual(await readFuseFile(fs, "/chart.png"), new Uint8Array(png));
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu", "file", "stdout"] as const) {
  test(`IPL ${admission} refusal preserves existing files and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0, checks = 0, rejected = false;
    try {
      await writeFuseFile(fs, "/prefipl", original);
      const result = await Promise.resolve(createMagickCommand({ limits: { ...(admission === "file" ? { maxFileBytes: 16 } : {}), ...(admission === "stdout" ? { maxOutputBytes: 16 } : {}) } }).execute({
        command: "magick", args: ["-size", "17x11", "xc:red", admission === "stdout" ? "ipl:-" : "ipl:prefipl"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output beyond admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { if (++checks === 3) throw reason; } } : {}),
      })).catch(error => { assert.equal(error, reason); rejected = true; return { exitCode: 1 }; });
      assert.equal(result.exitCode, 1);
      const message = Buffer.concat(stderr).toString();
      if (!rejected) assert.ok(message.includes(admission === "memory" || admission === "cpu" ? reason.message : "limit"), message);
      if (admission === "cpu") assert.equal(checks, 3);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefipl"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefipl"]);
    } finally { await fs.destroy(); }
  });
}

test("cancelling IPL conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel IPL input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefipl", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "ipl:prefipl"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefipl"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefipl"]);
  } finally { await fs.destroy(); }
});

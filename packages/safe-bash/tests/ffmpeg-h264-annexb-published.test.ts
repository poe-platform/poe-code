import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-h264-annexb.json" with { type: "json" };

for (const [name, input, format] of [
  ["MP4 control", fixture.mp4Hex, ""],
  ["automatic Annex B", fixture.annexBHex, ""],
  ["explicit Annex B", fixture.annexBHex, "-f h264"]
]) {
  test(`bundled FFmpeg decodes ${name} to recorded YUV420P bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(input!, "hex"));
    const result = await shell.exec(`ffmpeg -v error -y ${format} -i /in -frames:v 1 -pix_fmt yuv420p -f rawvideo /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 1536);
    assert.equal(output.toString("hex"), fixture.yuv420pHex);
  });
}

test("bundled Annex B decoding preserves B-frame display order and the frame cap", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.mp4", readFileSync(new URL(
    "../../safe-bash-command-ffprobe/src/fixtures/mp4-ast/h264-b-frames.mp4", import.meta.url)));
  const control = await shell.exec("ffmpeg -v error -i /in.mp4 -pix_fmt yuv420p -f rawvideo /control");
  assert.equal(control.exitCode, 0, control.stderr);
  const expected = Buffer.from(await readFuseFile(fs, "/control"));
  assert.equal(expected.length, 20 * 64 * 48 * 3 / 2);
  const remuxed = await shell.exec("ffmpeg -v error -i /in.mp4 -c:v copy -bsf:v h264_mp4toannexb -f h264 /in");
  assert.equal(remuxed.exitCode, 0, remuxed.stderr);
  const decoded = await shell.exec("ffmpeg -v error -i /in -pix_fmt yuv420p -f rawvideo /out");
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  const capped = await shell.exec("ffmpeg -v error -y -f h264 -i /in -frames:v 1 -pix_fmt yuv420p -f rawvideo /out");
  assert.equal(capped.exitCode, 0, capped.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected.subarray(0, 64 * 48 * 3 / 2));
});

test("bundled Annex B decoding retains output admission and releases its memory reservation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.annexBHex, "hex"));
  let written = 0, reserved = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 1535 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "h264", "-i", "/in", "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /output limit exceeded/);
  assert.equal(written, 0);
  assert.equal(reserved, 0);
});

for (const rejectedBudget of ["memory", "CPU"] as const) {
  test(`bundled Annex B decoding rejects exhausted ${rejectedBudget} budgets before reading input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const read = t.mock.method(fs, "read");
    const failure = new Error(`${rejectedBudget} budget exhausted`);
    let stdinReads = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "h264", "-i", "pipe:0", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () { stdinReads++; yield Buffer.from(fixture.annexBHex, "hex"); })(),
      stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
      ...(rejectedBudget === "memory" ? { memoryBudget: { reserve() { throw failure; } } }
        : { checkBudget() { throw failure; } })
    })), error => error === failure);
    assert.equal(stdinReads, 0);
    assert.equal(read.mock.callCount(), 0);
  });
}

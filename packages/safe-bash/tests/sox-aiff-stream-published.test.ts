import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { createSoxCommand, soxCommands } from "../src/commands/sox/index.js";

// FFmpeg 7.0.2 nonseekable AIFF: FORM, COMM frames and SSND lengths are zero.
// SoX 14.4.2 returns all 17 PCM16LE samples in reverse order, without warnings.
const nativeAiff = Buffer.from(
  "464f524d0000000041494646434f4d4d000000120001000000000010400bfa00000000000000" +
  "53534e4400000000000000000000000080008305860a890f8c148f19921e952398289b2d" +
  "9e32a137a43ca741aa46ad4bb050", "hex");
const nativeReversed = Buffer.from(
  "50b04bad46aa41a73ca437a1329e2d9b289823951e92198f148c0f890a8605830080", "hex");
const reverse = "sox -D -t aiff - -t raw -b 16 -e signed-integer -L /out reverse";

test("bundled SoX reads recorded nonseekable AIFF from stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/native.aiff", nativeAiff);
  const result = await shell.exec(`${reverse} < /native.aiff`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), nativeReversed);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/native.aiff")), nativeAiff);
});

for (const [frames, channels] of [[17, 1], [257, 2], [4097, 2]] as const) {
  test(`bundled FFmpeg AIFF pipe retains ${frames} frames across ${channels} channels`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands()).use(soxCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.alloc(frames * channels * 2);
    const expected = Buffer.alloc(input.length);
    for (let frame = 0; frame < frames; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const sample = ((frame * 773 + channel * 12347) % 65536) - 32768;
        input.writeInt16LE(sample, (frame * channels + channel) * 2);
        expected.writeInt16LE(sample, ((frames - frame - 1) * channels + channel) * 2);
      }
    }
    await writeFuseFile(fs, "/in", input);
    const encode = `ffmpeg -v error -y -f s16le -ar 8000 -ac ${channels} -i /in -f aiff`;
    const piped = await shell.exec(`${encode} - | ${reverse}`);
    assert.equal(piped.exitCode, 0, piped.stderr);
    assert.equal(piped.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    // The ordinary seekable file route must retain the same complete frames.
    const file = await shell.exec(`${encode} /file.aiff && ${reverse.replace("aiff -", "aiff /file.aiff")}`);
    assert.equal(file.exitCode, 0, file.stderr);
    assert.equal(file.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const mode of ["fragmented", "input", "output", "operations", "memory", "work", "cancel"] as const) {
  test(`bundled SoX streaming AIFF respects ${mode} boundaries`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(`${mode} stopped`);
    let reserved = 0, peak = 0, checks = 0, read = false, closed = false;
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const limits = mode === "input" ? { maxInputBytes: nativeAiff.length - 1 }
      : mode === "output" ? { maxOutputBytes: nativeReversed.length - 1 }
      : mode === "operations" ? { maxOperations: 1 } : {};
    const result = createSoxCommand({ limits }).execute({
      command: "sox", args: ["-D", "-t", "aiff", "-", "-t", "raw", "-b", "16", "-e", "signed-integer", "-L", "-", "reverse"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {
        try {
          for (let offset = 0; offset < nativeAiff.length; offset += 7) {
            read = true;
            if (mode === "cancel") controller.abort(reason);
            yield nativeAiff.subarray(offset, offset + 7);
          }
        } finally { closed = true; }
      })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      checkBudget() {
        checks++;
        if (mode === "work" && read) throw reason;
      },
      memoryBudget: { reserve(bytes) {
        if (mode === "memory") throw reason;
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    if (mode === "memory" || mode === "work" || mode === "cancel") {
      await assert.rejects(async () => result, error => error === reason);
    } else {
      const outcome = await result;
      assert.equal(outcome.exitCode, mode === "fragmented" ? 0 : 1, Buffer.concat(stderr).toString());
      if (mode === "fragmented") {
        assert.deepEqual(Buffer.concat(stdout), nativeReversed);
        assert.equal(Buffer.concat(stderr).toString(), "");
      } else assert.ok(Buffer.concat(stderr).toString().includes("limit exceeded"));
    }
    if (mode !== "fragmented") assert.equal(Buffer.concat(stdout).length, 0);
    assert.ok(checks > 0);
    if (mode !== "memory") assert.ok(peak > 0);
    assert.equal(reserved, 0);
    if (read) assert.ok(closed, "failure and success both close the input producer");
  });
}

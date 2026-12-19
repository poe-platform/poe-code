import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-ogg-flac.json" with { type: "json" };

// FFmpeg 5.1.4 WASM encoded and decoded the independent FLAC/Vorbis inputs.
// FFmpeg 7.0.2 WASM verified the former AST encoder's FLAC and the Opus input.
test("bundled FFmpeg decodes independent and product Ogg FLAC to every PCM16 sample", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const pcm = Buffer.from(fixture.pcm16Hex, "hex");
  assert.equal(pcm.length, 257 * 2 * 2);
  await writeFuseFile(fs, "/pcm", pcm);
  await writeFuseFile(fs, "/independent", Buffer.from(fixture.independentHex, "hex"));
  await writeFuseFile(fs, "/legacy", Buffer.from(fixture.legacyEncodedHex, "hex"));
  const encoded = await shell.exec("ffmpeg -v error -f s16le -ar 16000 -ac 2 -i /pcm -c:a flac -f ogg /encoded");
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  const amplified = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i += 2) amplified.writeInt16LE(pcm.readInt16LE(i) * 2, i);
  for (const input of ["/independent", "/legacy", "/encoded"]) {
    const probe = await shell.exec(`ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of json ${input}`);
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: "flac", sample_rate: "16000", channels: 2 }]);
    const decoded = await shell.exec(`ffmpeg -v error -y -f ogg -i ${input} -c:a pcm_s16le -f s16le /decoded`);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded")), pcm);
    const filtered = await shell.exec(`ffmpeg -v error -y -f ogg -i ${input} -af volume=2 -c:a pcm_s16le -f s16le /filtered`);
    assert.equal(filtered.exitCode, 0, filtered.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/filtered")), amplified);
  }
});

for (const control of fixture.controls) {
  test(`bundled Ogg ${control.codec} decoding retains the recorded PCM control`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(control.encodedHex, "hex"));
    const probe = await shell.exec("ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of json /in");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: control.codec, sample_rate: String(control.rate), channels: 2 }]);
    const result = await shell.exec("ffmpeg -v error -f ogg -i /in -c:a pcm_s16le -f s16le /out");
    assert.equal(result.exitCode, 0, result.stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(control.pcm16Hex, "hex");
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i += 2) {
      assert.ok(Math.abs(actual.readInt16LE(i) - expected.readInt16LE(i)) <= 1, `sample ${i / 2}`);
    }
  });
}

for (const limited of [false, true]) {
  test(`bundled Ogg FLAC decoding releases its memory reservation on ${limited ? "output limit" : "success"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.independentHex, "hex"));
    const pcm = Buffer.from(fixture.pcm16Hex, "hex");
    const output: Uint8Array[] = [];
    let diagnostic = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: pcm.length - (limited ? 1 : 0) } }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "ogg", "-i", "/in", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.ok(peak > 0);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    if (limited) {
      assert.notEqual(result.exitCode, 0);
      assert.match(diagnostic, /output limit exceeded/);
      assert.ok(Buffer.concat(output).length < pcm.length);
    } else {
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(Buffer.concat(output), pcm);
    }
  });
}

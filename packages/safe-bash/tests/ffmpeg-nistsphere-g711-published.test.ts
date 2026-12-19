import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/nistsphere-g711.json" with { type: "json" };

// Canonical 1024-byte Sphere headers, independently encoded G.711 payloads,
// and exact PCM16/copy-hash outputs recorded with FFmpeg 5.1.4 WASM.
for (const fixture of fixtures) {
  test(`bundled Sphere ${fixture.codec} preserves probing, decoded PCM and packet bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);

    for (const format of ["", "-f nistsphere"]) {
      const decoded = await shell.exec(`ffmpeg -v error -y ${format} -i /in -c:a pcm_s16le -f s16le /out`);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.decodedHex, "hex"));
    }

    const copied = await shell.exec("ffmpeg -v error -y -f nistsphere -i /in -c:a copy -f hash -hash sha256 /hash");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/hash")).toString(), fixture.copyHash);

    const probed = await shell.exec("ffprobe -v error -f nistsphere -show_streams -show_packets -of json /in");
    assert.equal(probed.exitCode, 0, probed.stderr);
    const { streams, packets } = JSON.parse(probed.stdout);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, fixture.codec);
    assert.equal(streams[0].sample_rate, String(fixture.rate));
    assert.equal(streams[0].channels, fixture.channels);
    assert.equal(streams[0].sample_fmt, "s16");
    assert.equal(streams[0].duration_ts, fixture.frames);
    assert.deepEqual(packets.map((packet: { pos: string; size: string; pts: number; duration: number }) =>
      [packet.pos, packet.size, packet.pts, packet.duration]),
    [["1024", String(input.length - 1024), 0, fixture.frames]]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const fixture of fixtures.filter(({ codec }) => codec === "pcm_mulaw" || codec === "pcm_alaw")) {
  test(`bundled Sphere ${fixture.codec} rejects invalid headers and enforces input limits`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(fixture.inputHex, "hex");
    const malformed = Buffer.from(input);
    malformed.write("     16\n", 8);
    await writeFuseFile(fs, "/in", malformed);
    const commands = [
      "ffmpeg -v error -y -f nistsphere -i /in -c:a pcm_s16le -f s16le /out",
      "ffprobe -v error -f nistsphere -show_streams -of json /in"
    ];
    for (const command of commands) {
      const result = await shell.exec(command);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes("Invalid data"), result.stderr);
    }

    await writeFuseFile(fs, "/in", input);
    shell.use(ffmpegCommands({ replace: true, limits: { maxInputBytes: input.length - 1 } }));
    for (const command of commands) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes("input limit exceeded"), result.stderr);
    }
  });
}

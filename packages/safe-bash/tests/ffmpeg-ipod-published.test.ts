import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-ipod.json" with { type: "json" };

test("bundled FFmpeg ipod muxer matches M4A extension selection and preserves ALAC", async () => {
  const outputs: Buffer[] = [];
  for (const [options, path] of [["-f ipod", "/out"], ["", "/out.m4a"]] as const) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec(`ffmpeg -v error -i /in -c:a copy ${options} ${path}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = Buffer.from(await readFuseFile(fs, path));
      assert.equal(output.toString("ascii", 4, 8), "ftyp");
      assert.equal(output.toString("ascii", 8, 12), "M4A ");
      outputs.push(output);

      const streams = [];
      const packets = [];
      const decoded = [];
      for (const source of ["/in", path]) {
        const probe = await shell.exec(`ffprobe -v error -show_entries stream=codec_name,codec_tag_string,sample_rate,channels,extradata_hash:packet=size,duration,data_hash -show_data_hash sha256 -of json ${source}`);
        assert.equal(probe.exitCode, 0, probe.stderr);
        const data = JSON.parse(probe.stdout);
        assert.equal(data.streams.length, 1);
        assert.equal(data.streams[0].codec_name, "alac");
        assert.equal(data.streams[0].sample_rate, "8000");
        assert.equal(data.streams[0].channels, 1);
        assert.ok(data.streams[0].extradata_hash.startsWith("SHA256:"));
        assert.equal(data.packets.length, 1);
        assert.equal(data.packets[0].duration, 64);
        assert.ok(data.packets[0].data_hash.startsWith("SHA256:"));
        streams.push(data.streams);
        packets.push(data.packets);
        const pcm = await shell.exec(`ffmpeg -v error -y -i ${source} -c:a pcm_s16le -f s16le /pcm`);
        assert.equal(pcm.exitCode, 0, pcm.stderr);
        const bytes = Buffer.from(await readFuseFile(fs, "/pcm"));
        assert.equal(bytes.length, 128);
        decoded.push(bytes);
      }
      assert.deepEqual(streams[1], streams[0]);
      assert.deepEqual(packets[1], packets[0]);
      assert.deepEqual(decoded[1], decoded[0]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  }
  assert.deepEqual(outputs[0], outputs[1]);
});

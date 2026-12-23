import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseMkv } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/automatic-subtitles.json" with { type: "json" };

for (const { name, args, streams, packets, subtitles } of fixture.cases) {
  it(`matches native subtitle mapping and retained packets: ${name}`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mkv", input);
    let stderr = "";
    const context = {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const result = await executeWithVolume(createFfmpegCommand(), context, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = parseMkv(volume.readFileSync("/out.mkv") as Buffer);
    assert.deepEqual(output.tracks.map(track => ({
      codec_type: track.type,
      tags: { language: track.language, ...(track.metadata?.title ? { title: track.metadata.title } : {}) },
      disposition: { default: track.disposition?.default ?? Number(track.enabled), forced: track.disposition?.forced ?? 0 }
    })), streams);
    for (const [index, track] of output.tracks.entries()) {
      assert.deepEqual(track.samples.map(sample => ({
        stream_index: index,
        pts_time: (sample.pts / track.timescale).toFixed(6),
        dts_time: (sample.dts / track.timescale).toFixed(6),
        data_hash: `SHA256:${createHash("sha256").update(sample.data).digest("hex")}`
      })), packets.filter(packet => packet.stream_index === index));
    }
    for (const [index, expected] of subtitles.entries()) {
      const extraction = await executeWithVolume(createFfmpegCommand(), {
        ...context, args: ["-y", "-v", "error", "-i", "/out.mkv", "-map", `0:s:${index}`, "-c:s", "srt", "/text.srt"]
      }, volume);
      assert.equal(extraction.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/text.srt", "utf8"), expected);
    }
    assert.deepEqual(volume.readFileSync("/in.mkv"), input);
  });
}

for (const sync of [false, true]) {
  for (const strip of [false, true]) {
    it(`selects one subtitle unless disabled (sync=${sync}, sn=${strip})`, async () => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.mkv", Buffer.from(fixture.inputHex, "hex"));
      const args = ["-v", "error", "-i", "/in.mkv", "-c", "copy", ...(strip ? ["-sn"] : []), "/out.mkv"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const output = parseMkv(volume.readFileSync("/out.mkv") as Buffer);
      assert.deepEqual(output.tracks.filter(track => track.type === "subtitle").map(track => track.language), strip ? [] : ["eng"]);
    });
  }
}

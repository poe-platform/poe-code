import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg drops packets with a negative noise interval", async () => {
  const input = "1\n00:00:01,000 --> 00:00:02,000\nA\n\n2\n00:00:03,000 --> 00:00:04,000\nB\n\n";
  const expected = "1\n00:00:03,000 --> 00:00:04,000\nB\n\n";
  const fs = await fixture({ "input.srt": input });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  try {
    const dropped = await shell.exec("ffmpeg -v error -i input.srt -c:s copy -bsf:s noise=drop=-2 output.srt");
    assert.equal(dropped.exitCode, 0, dropped.stderr);
    assert.equal(dropped.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.srt")), expected);
    const kept = await shell.exec("ffmpeg -v error -i input.srt -c:s copy -bsf:s noise=drop=0 -f srt pipe:1");
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.equal(kept.stdout, input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input.srt")), input);
  } finally { await shell.dispose(); }
});

test("bundled ffmpeg drops packets by their payload size", async () => {
  const input = readFileSync(new URL("../../../safe-bash-command-ffmpeg/src/fixtures/gray-encode.mp4", import.meta.url));
  const fs = await fixture({});
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands());
  const probe = "ffprobe -v error -show_packets -show_data_hash sha256 -show_entries packet=size,data_hash -of json";
  try {
    await writeFuseFile(fs, "/work/input.mp4", input);
    const original = await shell.exec(`${probe} input.mp4`);
    assert.equal(original.exitCode, 0, original.stderr);
    const packets = JSON.parse(original.stdout).packets as { size: string; data_hash: string }[];
    assert.deepEqual(packets.map(packet => packet.size), ["795", "258"]);
    for (const [expression, retained] of [["eq(size,795)", 1], ["eq(n,1)", 0]] as const) {
      const result = await shell.exec(`ffmpeg -y -v error -i input.mp4 -c copy -bsf:v "noise=drop='${expression}'" output.mp4`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = await shell.exec(`${probe} output.mp4`);
      assert.equal(output.exitCode, 0, output.stderr);
      assert.deepEqual(JSON.parse(output.stdout).packets, [packets[retained]]);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/input.mp4")), input);
  } finally { await shell.dispose(); }
});

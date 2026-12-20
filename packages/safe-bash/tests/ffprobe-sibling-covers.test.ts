import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/m4a-multiple-covers/expected.json" with { type: "json" };

// Recorded FFprobe 5.1.4 results with FFmpeg 7 stream_groups and packet flags.
// These fixtures put each image in its own sibling covr item. Their projections
// match the two-data-child fixtures: J = JPEG 16x8/270 bytes, P = PNG 12x6/95 bytes.
async function probe(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

for (const fixture of fixtures) {
  test(`bundled ffprobe retains sibling ${fixture.name} covers in source order`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.m4a", readFileSync(new URL(`./fixtures/m4a-sibling-covers/${fixture.name}.m4a`, import.meta.url)));
    for (const entry of fixture.cases) {
      assert.deepEqual(await probe(fs, entry.args), entry.expected, entry.name);
      if (entry.name.endsWith("/v/packet")) {
        assert.deepEqual(await probe(fs, entry.args.map(arg => arg === "v" ? "v:0" : arg)),
          { packets: entry.expected.packets!.slice(0, 1) }, `${fixture.name}/v:0/packet`);
      }
      if (entry.name.endsWith("/v/cover")) {
        assert.deepEqual(await probe(fs, entry.args.map(arg => arg === "v" ? "v:0" : arg)),
          { ...entry.expected, streams: entry.expected.streams!.slice(0, 1) }, `${fixture.name}/v:0/cover`);
      }
    }
  });
}

test("sibling M4A covers preserve AAC stream fields and every packet payload", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reports = [];
  for (const layout of ["multiple", "sibling"]) {
    await writeFuseFile(fs, "/in.m4a", readFileSync(new URL(`./fixtures/m4a-${layout}-covers/JP.m4a`, import.meta.url)));
    const report = await probe(fs, ["-select_streams", "a", "-show_streams", "-show_packets", "-show_data_hash", "sha256", "-of", "json", "/in.m4a"]);
    assert.equal(report.streams.length, 1);
    assert.equal(report.streams[0].index, 0);
    assert.equal(report.streams[0].codec_name, "aac");
    assert.ok(report.packets.length > 0);
    assert.ok(report.packets.every((packet: { data_hash?: string }) => packet.data_hash?.startsWith("SHA256:")));
    reports.push(report);
  }
  assert.deepEqual(reports[1], reports[0]);
});

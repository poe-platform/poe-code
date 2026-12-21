import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-stream-tags.json" with { type: "json" };

test("bundled ffprobe omits invented APNG language tags", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/clip.png", Buffer.from(fixtures[0]!.inputHex, "hex"));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-count_packets", "-show_entries",
      "stream=nb_read_packets:stream_tags", "-of", "json", "/clip.png"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(JSON.parse(stdout), {
    programs: [], stream_groups: [], streams: [{ nb_read_packets: "3" }]
  });
});

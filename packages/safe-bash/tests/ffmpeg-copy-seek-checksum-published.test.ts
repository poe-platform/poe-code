import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 packet clocks and checksums, shared with the AST command.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "../../safe-bash-command-ffmpeg/src/fixtures/copy-seek-checksum.json.gz", import.meta.url
))).toString()) as { inputHex: string; cases: { name: string; args: string[]; packets: number[][] }[] };

for (const { name, args, packets } of fixture.cases) {
  test(`bundled ffmpeg retains copied seek clocks for ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    assert.ok(output.includes("#tb 0: 1/10240\n"), output);
    assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 6).map(Number)), packets);
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

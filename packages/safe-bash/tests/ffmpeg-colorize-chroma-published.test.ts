import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Three YUV444P frames per case, recorded with FFmpeg 7.0.2.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-colorize-chroma.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; outputHex: string }[];

for (const fixture of fixtures) {
  test(`bundled ffmpeg matches recorded ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    // One same-format control per frame size; the remaining cases vary chroma.
    const colorize = fixture.args[fixture.args.indexOf("-vf") + 1]!;
    const filters = fixture.name.endsWith("/base/hue") ? ["null", colorize] : [colorize];
    for (const filter of filters) {
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = filter;
      let stderr = "";
      let reserved = 0;
      let reservations = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...args], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          assert.ok(bytes > 0);
          reservations++;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
        filter === "null" ? input : Buffer.from(fixture.outputHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(reservations > 0);
      assert.equal(reserved, 0);
    }
  });
}

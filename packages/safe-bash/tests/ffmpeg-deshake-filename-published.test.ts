import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-deshake-filename.json" with { type: "json" };

// Two FFmpeg 7.0.2 recordings agree on every frame and CSV byte for both paths.
test("bundled deshake changes only the selected diagnostic path", async t => {
  let firstCsv: string | undefined;
  for (const entry of fixture.cases) {
    await t.test(entry.filename, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
      const expected = inflateSync(Buffer.from(fixture.outputDeflate, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0, writes = 0;
      const write = fs.write!;
      fs.write = async (ino, fh, offset, bytes, options) => {
        assert.ok(reserved >= input.length + expected.length + Buffer.byteLength(fixture.motionCsv));
        writes++;
        return write(ino, fh, offset, bytes, options);
      };
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: entry.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      const csv = new TextDecoder().decode(await readFuseFile(fs, entry.filename));
      // Wasm preserves signed zero; the native reference build prints positive zero.
      assert.equal(csv.replaceAll("-0.000000", "0.000000"), fixture.motionCsv);
      if (firstCsv !== undefined) assert.equal(csv, firstCsv);
      firstCsv = csv;
      const other = fixture.cases.find(candidate => candidate.filename !== entry.filename)!;
      await assert.rejects(readFuseFile(fs, other.filename), { code: "ENOENT" });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(writes > 1);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
});

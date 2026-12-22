import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUVA444P main frames at 4 fps and three
// secondary frames at 3 fps, at 16x12 and 24x16. Only main frame 1 changes
// its secondary selection: default chooses frame 0; nearest chooses frame 1.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-sync.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const fixture of cases) {
  test(`bundled blend matches recorded timestamp selection: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(fixture.inputHex, "hex");
      const secondary = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", secondary);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
      const indices = fixture.args.some(arg => arg.includes("ts_sync_mode=nearest"))
        ? [0, 1, 1, 2, 2, 2] : [0, 0, 1, 2, 2, 2];
      const frameBytes = secondary.length / 3;
      assert.deepEqual(output, Buffer.concat(indices.map(index => secondary.subarray(index * frameBytes, (index + 1) * frameBytes))));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    } finally {
      await fs.destroy();
    }
  });
}

for (const stop of ["memory", "cancel", "budget"]) {
  test(`bundled blend honors ${stop} limits and releases reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[1]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop blend: ${stop}`);
    let reserved = 0, allocations = 0, writes = 0;
    t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
      construct(target, args) { allocations++; return Reflect.construct(target, args); }
    }));
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.equal(bytes.length, fixture.secondHex.length / 2 / 3, "one secondary frame is emitted before interruption");
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") {
          assert.ok(bytes >= 512 * 1024 * 1024);
          throw reason;
        }
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    if (stop === "memory") assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}

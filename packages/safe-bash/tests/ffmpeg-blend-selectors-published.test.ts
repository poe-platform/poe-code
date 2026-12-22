import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six main YUVA444P frames at 4 fps and three
// secondary frames at 3 fps, synchronized as 0,0,1,2,2,2.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-selectors.json.gz", import.meta.url))).toString()) as {
  size: string; args: string[]; inputHex: string; secondHex: string;
  outputs: { expression: string; hex: string }[];
}[];

for (const fixture of fixtures) {
  for (const { expression, hex } of [...fixture.outputs, { expression: "null", hex: fixture.inputHex }]) {
    test(`bundled blend selects recorded YUVA planes: ${fixture.size} ${expression}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex"), second = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", second);
      const args = [...fixture.args];
      args[args.indexOf("-filter_complex") + 1] = expression === "null" ? "[0:v]null" : `[0:v][1:v]blend=${expression}`;
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          assert.ok(checks > 0, "check work budget before reserving the runtime");
          assert.ok(bytes >= 512 * 1024 * 1024, "admit the bounded WASM heap before processing");
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(hex, "hex"));
      const planeBytes = input.length / (6 * 4);
      for (const [frame, secondary] of [0, 0, 1, 2, 2, 2].entries()) {
        for (let plane = 0; plane < 4; plane++) {
          const useSecond = expression === "all_expr=B" || expression === `c${plane}_expr=B`;
          const start = (frame * 4 + plane) * planeBytes;
          const source = useSecond ? second : input;
          const sourceStart = ((useSecond ? secondary : frame) * 4 + plane) * planeBytes;
          assert.deepEqual(output.subarray(start, start + planeBytes), source.subarray(sourceStart, sourceStart + planeBytes));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled blend selectors stop between output frames on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const args = [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"];
    args[args.indexOf("-filter_complex") + 1] = "[0:v][1:v]blend=all_expr=B";
    const controller = new AbortController(), reason = new Error(`stop blend selectors: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.equal(bytes.length, fixture.inputHex.length / (2 * 6));
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

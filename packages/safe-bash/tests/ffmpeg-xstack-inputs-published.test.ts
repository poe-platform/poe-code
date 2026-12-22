import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUV444P frames at 8x8 and 16x16.
const fixtures: {
  case: { name: string; args: string[]; inputHex: string; secondHex: string };
  expectedHex: string;
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-xstack-inputs.json.gz", import.meta.url))).toString());

for (const { case: fixture, expectedHex } of fixtures) {
  test(`bundled xstack ignores unused trailing positions: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = [Buffer.from(fixture.inputHex, "hex"), Buffer.from(fixture.secondHex, "hex")];
    await writeFuseFile(fs, "/in", inputs[0]!);
    await writeFuseFile(fs, "/in2", inputs[1]!);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
    // Independently verify every Y/U/V scanline and frame stays in input order.
    const size = Number(fixture.args[fixture.args.indexOf("-video_size") + 1]!.split("x")[0]);
    for (let offset = 0; offset < inputs[0]!.length; offset += size) {
      assert.deepEqual(output.subarray(offset * 2, offset * 2 + size), inputs[0]!.subarray(offset, offset + size));
      assert.deepEqual(output.subarray(offset * 2 + size, (offset + size) * 2), inputs[1]!.subarray(offset, offset + size));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), inputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), inputs[1]);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled xstack still rejects missing input positions", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
  const args = [...fixture.args];
  args[args.indexOf("-filter_complex") + 1] = "[0:v][1:v]xstack=layout=0_0:inputs=2";
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("xstack"), stderr);
  await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
});

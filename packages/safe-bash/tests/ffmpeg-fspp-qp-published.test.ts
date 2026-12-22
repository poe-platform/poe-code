import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// FFmpeg n8.1.4-42-g989534991c recordings: ten 64x64 YUV420P frames at 5 fps, qp=8 and qp=40.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-fspp-qp.json.gz", import.meta.url
))).toString()) as {
  inputHex: string;
  cases: { args: string[]; expectedHex: string }[];
};

test("bundled fspp applies fixed quantizers to every YUV420P plane through EOF", async t => {
  const outputs: Buffer[] = [];
  for (const recorded of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peakReserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recorded.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(recorded.expectedHex, "hex");
    assert.equal(output.length, 10 * 64 * 64 * 3 / 2);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing native byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks CPU budget during execution");
    assert.ok(peakReserved > 0, "accounts for runtime memory");
    assert.ok(peakReserved <= 514 * 1024 * 1024, "bounds runtime and transfer buffers");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 39829);
});

test("bundled fspp stops active transform work on budget exhaustion and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("fspp CPU budget exhausted");
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
    } },
    stderr: { async write() {} },
    checkBudget() { if (writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: 1024 * 1024 }, { maxCpuMs: -1 }]) {
  test(`bundled fspp rejects ${JSON.stringify(limits)} before replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    await assert.rejects(shell.exec(`ffmpeg -y ${fixture.cases[0]!.args.map(arg => `'${arg}'`).join(" ")}`, {
      limits
    }), { name: "maxCpuMs" in limits ? "RangeError" : "ShellLimitError" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

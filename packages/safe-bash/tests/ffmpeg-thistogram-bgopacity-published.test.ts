import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-thistogram-bgopacity.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: five 12x8 YUVA444P frames at 4 fps, Y selected.
test("bundled thistogram initializes background alpha without changing color planes", async t => {
  const colors: Buffer[] = [];
  for (const fixture of fixtures) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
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
    assert.equal(result.exitCode, 0, `${fixture.name}: ${stderr}`);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 5 * 4 * 256 * 4);
    assert.deepEqual(output, expected, fixture.name);
    const frameColors: Buffer[] = [];
    for (let frame = 0; frame < 5; frame++) {
      const start = frame * 4 * 256 * 4;
      frameColors.push(output.subarray(start, start + 3 * 4 * 256));
      assert.deepEqual(output.subarray(start + 3 * 4 * 256, start + 4 * 4 * 256),
        Buffer.alloc(4 * 256, fixture.alpha), `${fixture.name}: frame ${frame} alpha`);
      assert.ok(output.subarray(start, start + 4 * 256).some(value => value > 0), "occupied Y bins");
    }
    colors.push(Buffer.concat(frameColors));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "processing consults the caller budget");
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded heap containing histogram history and output copies");
    assert.equal(reserved, 0);
  }
  for (const color of colors.slice(1)) assert.deepEqual(color, colors[0]);
});

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled thistogram background alpha honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop thistogram background alpha: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "cpu" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}

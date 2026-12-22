import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: ffmpeg -y -i INPUT -f f32le OUTPUT.
const fixtures: Record<string, string> = JSON.parse(gunzipSync(
  readFileSync(new URL("./fixtures/aac-memory.json.gz", import.meta.url))).toString());

for (const name of ["lc", "main", "surround"]) {
  for (const format of ["null", "f32le"]) {
    for (const [maxMemoryBytes, afterParsing] of [[64, false], [64, true], [64 * 1024 * 1024, false]] as const) {
      it(`budgets ${name} AAC decoding to ${format} with ${maxMemoryBytes} bytes${afterParsing ? " after parsing" : " total"}`, async () => {
        const volume = Volume.fromJSON({ "/in": Buffer.from(fixtures[`${name}.aac`]!, "base64"), "/out": "KEEP" });
        let stderr = "";
        let reserved = 0;
        const limits = { maxMemoryBytes: afterParsing ? Infinity : maxMemoryBytes };
        const asts = allMediaAsts().map(ast => ({ ...ast, parse(bytes: Uint8Array, options: Parameters<typeof ast.parse>[1]) {
          const doc = ast.parse(bytes, options);
          if (afterParsing) limits.maxMemoryBytes = options!.budget!.getStats().currentMemoryBytes + maxMemoryBytes;
          return doc;
        } }));
        let peak = -1;
        const result = await executeWithVolume(createFfmpegCommand({
          limits, asts,
          onMetrics(metrics) { peak = metrics.peakMemoryBytes; }
        }), {
          command: "ffmpeg", args: ["-y", "-i", "/in", "-f", format, "/out"],
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(reserved, 0);
        if (maxMemoryBytes === 64) {
          assert.notEqual(result.exitCode, 0);
          assert.match(stderr, /maxMemoryBytes/);
          assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
        } else {
          assert.equal(result.exitCode, 0, stderr);
          assert.ok(peak >= 4096 * (name === "surround" ? 6 : 2) * 4);
          if (format === "f32le") {
            const actual = volume.readFileSync("/out") as Buffer;
            const expected = Buffer.from(fixtures[`${name}.f32`]!, "base64");
            assert.equal(actual.length, expected.length);
            for (let offset = 0; offset < actual.length; offset += 4) {
              assert.ok(Math.abs(actual.readFloatLE(offset) - expected.readFloatLE(offset)) < 3e-5, `sample ${offset / 4}`);
            }
          }
        }
      });
    }
  }
}

for (const failure of ["cancel", "parent memory", "input limit", "output limit"]) {
  it(`preserves AAC output and releases reservations on ${failure}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixtures["lc.aac"]!, "base64"), "/out": "KEEP" });
    const controller = new AbortController();
    const reason = new Error(failure);
    let reserved = 0;
    let stderr = "";
    const command = createFfmpegCommand({ limits: {
      maxMemoryBytes: 64 * 1024 * 1024,
      ...(failure === "input limit" ? { maxInputBytes: 64 } : {}),
      ...(failure === "output limit" ? { maxOutputBytes: 64 } : {})
    } });
    const run = executeWithVolume(command, {
      command: "ffmpeg", args: ["-y", "-i", "/in", "-f", "f32le", "/out"],
      cwd: "/", env: {}, signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (bytes > 32768) {
          if (failure === "parent memory") throw reason;
          if (failure === "cancel") controller.abort(reason);
        }
        reserved += bytes;
        return () => { reserved -= bytes; };
      } },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (failure === "cancel" || failure === "parent memory") await assert.rejects(run, error => error === reason);
    else {
      assert.notEqual((await run).exitCode, 0);
      assert.match(stderr, failure === "input limit" ? /EFBIG/ : /maxOutputBytes/);
    }
    assert.equal(reserved, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}
